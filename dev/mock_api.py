#!/usr/bin/env python3
"""Mock Orca Board API for frontend development (stdlib only).

Serves index.html, /vendor/* and the endpoints of docs/reference/api.md with
SYNTHETIC data. It never opens ~/.orca/orchestration.db.

    python3 dev/mock_api.py            # http://127.0.0.1:8519/
    python3 dev/mock_api.py --port 8520 --name Remote   # a second board source for the Orca plugin
    python3 dev/mock_api.py --port 8520 --name Remote --shared-runs   # shares one run id with other
                                         # --shared-runs mocks, as a desktop Orca that keeps copies of a
                                         # remote runtime's runs does; the board lists it once

Timeline after start (so every board effect can be seen):
  every ~3 s    heartbeat / status messages from the working workers
  t = 8 s       the spawned SQL worker finishes (completion flash, worker_done)
  t = 10 s      the backend worker spawns a second sub-worker for the tests task
  t = 20 s      the pending decision gate resolves (diamond settles)
  every 12 s    a "smoke probe" task is re-dispatched, then alternately
                fails (shake, escalation) or completes (flash, worker_done)
  every 50 s    a new decision gate opens on the frontend task, resolves 20 s later

Health flags it shows from the start (see /api/profiles for the synthetic baselines):
  stalled       "T5 index the docs search": working, silent for ~9 min
  long-running  "T3 frontend" (claude): past the P95 of 600 s of earlier claude workers
  retry storm   "Flaky e2e suite": 4 dispatches (3 retries); the smoke probe becomes one too
  fan-out       "T6 lint every package": 14 child tasks, above the 9 of earlier runs
  gate waiting  "Merge the lint fixes without review?": open for ~14 min, never resolves
"""

import argparse
import hashlib
import json
import os
import socket
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from orca_board import thresholds  # noqa: E402  (stdlib only; the same derivation as the real server)
STATIC = os.path.join(ROOT, "orca_board", "static")
VENDOR = os.path.join(STATIC, "vendor")
DEFAULT_PORT = 8519
NAME = "Mock"  # run objectives start with this; --name sets it, to tell two mocks apart
SHARED = False  # --shared-runs: the live run has the same id and objective in every mock that sets it
FORBIDDEN_PORT = 8510  # the real server's port; the mock never takes it

LOCK = threading.Condition()
START = time.time()

RUNS, TASKS, DISPATCHES, GATES, MESSAGES = {}, {}, {}, {}, []
LOG = []  # append-only list of (run_id, event, payload, message_seq_at_emit)
workers = ["ctx_b2c2d1", "ctx_f3e4d2", "ctx_5q1md1"]  # live workers that send heartbeats
SEQ = [0]

R1 = "run_7f3c9a1e2b40"
R2 = "run_2a9d0c55e111"
COORD_TERM = {R1: "term_00c0ffee-0000-4000-8000-00000000c001",
              R2: "term_00c0ffee-0000-4000-8000-00000000c002"}


def set_run_ids(name, shared):
    """Run ids per mock: the default mock keeps the fixed ids above. A named mock gets ids of its own,
    so two sources have different runs; with --shared-runs its live run keeps the fixed id."""
    global R1, R2, COORD_TERM
    if name == "Mock" and not shared:
        return
    own = lambda n: "run_" + hashlib.sha256(("%s/%d" % (name, n)).encode("utf-8")).hexdigest()[:12]  # noqa: E731
    r1 = R1 if shared else own(1)
    r2 = own(2)
    COORD_TERM = {r1: COORD_TERM[R1], r2: COORD_TERM[R2]}
    R1, R2 = r1, r2


def ts(offset_s=0.0):
    """SQLite-style UTC text timestamp, offset in seconds from now."""
    d = datetime.now(timezone.utc) + timedelta(seconds=offset_s)
    return d.strftime("%Y-%m-%d %H:%M:%S")


def iso(offset_s=0.0):
    """The second format Orca stores (worker_dispatches.updated_at, *.completed_at)."""
    d = datetime.now(timezone.utc) + timedelta(seconds=offset_s)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (d.microsecond // 1000)


def norm(t):
    """Normalise either stored format to 'YYYY-MM-DD HH:MM:SS' (cursor, last_activity, history t)."""
    return t[:19].replace("T", " ") if t else t


def term_for(dispatch_id):
    n = abs(hash(dispatch_id)) % (16 ** 12)
    return "term_%08x-0000-4000-8000-%012x" % (n % (16 ** 8), n)


# ---------------------------------------------------------------- objects

def run_obj(rid):
    r = RUNS[rid]
    counts = {}
    for t in TASKS.values():
        if t["run_id"] == rid:
            counts[t["status"]] = counts.get(t["status"], 0) + 1
    active = sum(1 for d in DISPATCHES.values()
                 if d["run_id"] == rid and d["state"] in ("starting", "ready", "stopping"))
    pending = sum(1 for g in GATES.values() if g["run_id"] == rid and g["status"] == "pending")
    stamps = [norm(m["created_at"]) for m in MESSAGES if m["run_id"] == rid]
    stamps += [norm(t["created_at"]) for t in TASKS.values() if t["run_id"] == rid]
    stamps += [norm(d["created_at"]) for d in DISPATCHES.values() if d["run_id"] == rid]
    out = dict(r)
    out.update(task_counts=counts, active_workers=active, pending_gates=pending,
               last_activity=max(stamps) if stamps else None)
    return out


def add_task(tid, rid, title, status, parent=None, deps=(), spec="", result=None,
             created=0.0, completed=None):
    TASKS[tid] = {
        "id": tid, "run_id": rid, "parent_id": parent, "title": title,
        "display_name": title, "status": status, "deps": list(deps),
        "spec": spec or ("Synthetic spec for %s.\n\nAcceptance:\n- renders\n- <script>alert(1)</script> stays text" % title),
        "result": result, "created_at": ts(created),
        "completed_at": iso(completed) if completed is not None else None,
    }
    return TASKS[tid]


def add_dispatch(did, rid, tid, state, agent, model, worktree, created=0.0, creator=None,
                 retry_of=None, presence=None, status=None, last_error=None, completed=None,
                 stage=None, depth=None):
    DISPATCHES[did] = {
        "id": did, "run_id": rid, "task_id": tid,
        "status": status or ("completed" if state == "done" else "failed" if state == "stopped" else "dispatched"),
        "state": state, "stage": stage or ("done" if state == "done" else "working"),
        "last_error": last_error, "worktree_id": worktree,
        "terminal_handle": term_for(did), "assignee_handle": term_for(did),
        "creator_dispatch_id": creator, "retry_of_dispatch_id": retry_of,
        "depth": depth if depth is not None else (2 if creator else 1),
        "agent": agent, "model": model, "presence": presence,
        "dispatched_at": ts(created), "completed_at": iso(completed) if completed is not None else None,
        "created_at": ts(created), "updated_at": iso(completed if completed is not None else created),
    }
    return DISPATCHES[did]


def add_gate(gid, rid, tid, question, options, created=0.0, resolution=None, resolved=None, sticky=False):
    GATES[gid] = {
        "id": gid, "run_id": rid, "task_id": tid, "question": question, "options": options,
        "status": "resolved" if resolution else "pending", "resolution": resolution,
        "created_at": ts(created), "resolved_at": ts(resolved) if resolved is not None else None,
    }
    if sticky:
        GATES[gid]["_sticky"] = True  # the simulation never resolves it
    return GATES[gid]


def ref(rid, handle):
    if handle.startswith("run:"):
        return {"kind": "coordinator", "id": handle[4:]}
    if handle.startswith("dispatch:"):
        return {"kind": "dispatch", "id": handle[9:]}
    for d in DISPATCHES.values():
        if handle in (d["terminal_handle"], d["assignee_handle"]):
            return {"kind": "dispatch", "id": d["id"]}
    for r, h in COORD_TERM.items():
        if handle == h:
            return {"kind": "coordinator", "id": r}
    return {"kind": "unknown", "id": handle}


def add_message(rid, mtype, frm, to, subject, body="", task_id=None, dispatch_id=None,
                created=0.0, priority="normal"):
    SEQ[0] += 1
    fr, tr = ref(rid, frm), ref(rid, to)
    if dispatch_id is None:
        for r in (fr, tr):
            if r["kind"] == "dispatch":
                dispatch_id = r["id"]
                break
    if task_id is None and dispatch_id in DISPATCHES:
        task_id = DISPATCHES[dispatch_id]["task_id"]
    m = {
        "id": "msg_%06d" % SEQ[0], "run_id": rid, "sequence": SEQ[0], "type": mtype,
        "priority": priority, "from_handle": frm, "to_handle": to, "from": fr, "to": tr,
        "dispatch_id": dispatch_id, "task_id": task_id, "thread_id": None,
        "subject": subject, "body": body, "created_at": ts(created),
    }
    MESSAGES.append(m)
    return m


def cursor():
    return {
        "message_seq": SEQ[0],
        "task_ts": max([norm(t["completed_at"] or t["created_at"]) for t in TASKS.values()] or [""]),
        "dispatch_ts": max([norm(d["updated_at"]) for d in DISPATCHES.values()] or [""]),
        "gate_ts": max([g["resolved_at"] or g["created_at"] for g in GATES.values()] or [""]),
    }


def _dt(t):
    return datetime.strptime(norm(t)[:19], "%Y-%m-%d %H:%M:%S") if t else None


def _gap(a, b):
    a, b = _dt(a), _dt(b)
    return int((b - a).total_seconds()) if a and b else None


def _median(vals):
    vals = sorted(v for v in vals if v is not None and v >= 0)
    if not vals:
        return None
    m = len(vals) // 2
    return vals[m] if len(vals) % 2 else (vals[m - 1] + vals[m]) // 2


def mock_stats(rid):
    """A Stats object (docs/API.md) computed from the synthetic in-memory state."""
    tasks = [t for t in TASKS.values() if t["run_id"] == rid]
    disp = [d for d in DISPATCHES.values() if d["run_id"] == rid]
    gates = [g for g in GATES.values() if g["run_id"] == rid]
    msgs = [m for m in MESSAGES if m["run_id"] == rid]
    count = lambda xs, k: {v: sum(1 for x in xs if x.get(k) == v) for v in {x.get(k) or "unknown" for x in xs}}
    stamps = [norm(x) for x in [m["created_at"] for m in msgs] + [t["created_at"] for t in tasks]
              + [t["completed_at"] for t in tasks] + [d["created_at"] for d in disp] if x]
    last = max(stamps) if stamps else None
    started = RUNS[rid]["created_at"]
    first = min((norm(d["created_at"]) for d in disp), default=None)
    by_status = count(tasks, "status")
    return {
        "tasks": {"total": len(tasks), "by_status": by_status,
                  "done": by_status.get("completed", 0), "failed": by_status.get("failed", 0)},
        "workers": {"total": len(disp), "active": sum(1 for d in disp if d["state"] in ("starting", "ready", "stopping")),
                    "by_state": count(disp, "state"), "by_agent": count(disp, "agent"),
                    "retries": sum(1 for d in disp if d.get("retry_of_dispatch_id")),
                    "spawned": sum(1 for d in disp if d.get("creator_dispatch_id"))},
        "messages": {"total": len(msgs), "by_type": count(msgs, "type")},
        "gates": {"total": len(gates), "pending": sum(1 for g in gates if g["status"] == "pending"),
                  "resolved": sum(1 for g in gates if g["status"] == "resolved"),
                  "median_resolve_s": _median([_gap(g["created_at"], g["resolved_at"]) for g in gates
                                               if g["status"] == "resolved"])},
        "time": {"started_at": started, "last_activity": last[:19] if last else None,
                 "elapsed_s": _gap(started, last), "idle_s": _gap(last, ts()),
                 "first_dispatch_s": _gap(started, first),
                 "median_task_s": _median([_gap(t["created_at"], t["completed_at"]) for t in tasks
                                           if t["status"] == "completed"]),
                 "median_worker_s": _median([_gap(d.get("dispatched_at") or d["created_at"], d.get("completed_at"))
                                             for d in disp])},
    }


# Synthetic history of earlier runs for /api/profiles: per agent (dispatches, failed, samples, median, P95)
# and per task title pattern (samples, median, P95, failed). The current run's numbers are computed.
HISTORY_AGENTS = {"claude": (182, 3, 170, 260, 600), "codex": (64, 7, 52, 340, 1500),
                  "cursor": (41, 6, 33, 120, 420), "opencode": (9, 0, 9, 610, 980)}
HISTORY_PATTERNS = [("t# frontend: board page and animations", 6, 1500, 2400, 1),
                    ("t# backend: server.py and sql module", 6, 1260, 2100, 0),
                    ("flaky e#e suite", 11, 85, 160, 5), ("t# index the docs search", 5, 300, 420, 0),
                    ("lint package", 120, 110, 240, 4), ("smoke probe (mock loop)", 60, 6, 9, 3)]
HISTORY_RUNS = {"earlier_runs": 19, "fanout_p95": 9, "depth_p95": 2, "heartbeat_gaps": 0, "heartbeat_p95_s": None}


def _rank(vals, p):
    vals = sorted(v for v in vals if v is not None)
    return vals[max(0, -(-p * len(vals) // 100) - 1)] if vals else None


def mock_profiles(rid, window):
    """A Profiles object (docs/reference/api.md) from the synthetic history above plus the live run."""
    cur = {}
    for d in DISPATCHES.values():
        if d["run_id"] != rid:
            continue
        a = cur.setdefault(d["agent"] or "unknown", {"dispatches": 0, "finished": 0, "failed": 0, "durs": []})
        a["dispatches"] += 1
        failed = d["status"] == "failed" or d["state"] == "stopped"
        if d["completed_at"]:
            a["finished"] += 1
            a["failed"] += 1 if failed else 0
            if not failed:
                a["durs"].append(_gap(d["dispatched_at"], d["completed_at"]))
    shape = lambda n, f, done, durs: {  # noqa: E731
        "dispatches": n, "finished": done, "failed": f, "failure_rate": round(f / done, 3) if done else None,
        "samples": len(durs), "median_s": _rank(durs, 50), "p95_s": _rank(durs, 95)}
    agents = []
    for name, (n, f, samples, med, p95) in HISTORY_AGENTS.items():
        c = cur.get(name)
        row = {"agent": name, "dispatches": n + (c["dispatches"] if c else 0), "finished": samples + f,
               "failed": f, "failure_rate": round(f / (samples + f), 3), "samples": samples,
               "median_s": med, "p95_s": p95,
               "run": shape(c["dispatches"], c["failed"], c["finished"], c["durs"]) if c else None}
        agents.append(row)
    agents.sort(key=lambda r: -r["dispatches"])
    slow = sorted(({"pattern": k, "example": k.capitalize(), "dispatches": n + f, "failed": f, "samples": n,
                    "median_s": med, "p95_s": p95} for k, n, med, p95, f in HISTORY_PATTERNS), key=lambda r: -r["p95_s"])
    history = dict(HISTORY_RUNS)
    limits, derived_from = thresholds.derive({}, history)
    first = RUNS[R2]["created_at"]
    return {
        "generated_at": ts(), "run": rid, "thresholds": limits, "derived_from": derived_from,
        "window": {"kind": "runs", "runs": window, "included": min(window, history["earlier_runs"] + 1),
                   "from": first, "to": RUNS[rid]["created_at"]},
        "agents": agents, "slowest": slow,
        "baselines": {"agent": {k: {"samples": v[2], "p95_s": v[4]} for k, v in HISTORY_AGENTS.items()},
                      "pattern": {k: {"samples": n, "p95_s": p95} for k, n, _m, p95, _f in HISTORY_PATTERNS}},
        "history": history,
    }


def emit(rid, event, payload):
    LOG.append((rid, event, payload, SEQ[0]))
    if event not in ("run", "stats") and rid in RUNS:
        LOG.append((rid, "stats", mock_stats(rid), SEQ[0]))


def emit_run(rid):
    emit(rid, "run", run_obj(rid))


# ---------------------------------------------------------------- seed data

def seed():
    RUNS[R2] = {"id": R2, "objective": NAME + ": finished docs sweep", "coordinator_handle": COORD_TERM[R2],
                "coordinator_handles": [COORD_TERM[R2]], "created_at": ts(-86400), "updated_at": ts(-84000)}
    add_task("task_d0c5a1", R2, "Sweep README links", "completed", created=-86300, completed=-85500,
             result="12 links checked, 2 fixed.")
    add_task("task_d0c5a2", R2, "Spell-check docs/", "completed", deps=["task_d0c5a1"], created=-86200,
             completed=-84100, result="No issues.")
    add_dispatch("ctx_d0c501", R2, "task_d0c5a1", "done", "claude", "haiku-5.5", "orca-board/docs-links",
                 created=-86250, completed=-85500)
    add_dispatch("ctx_d0c502", R2, "task_d0c5a2", "done", "codex", "gpt-5-codex", "orca-board/docs-spell",
                 created=-85400, completed=-84100)
    c2 = "run:" + R2
    add_message(R2, "dispatch", c2, "dispatch:ctx_d0c501", "Sweep links", created=-86250)
    add_message(R2, "worker_done", "dispatch:ctx_d0c501", c2, "Links fixed", "12 links checked.", created=-85500)
    add_message(R2, "dispatch", c2, "dispatch:ctx_d0c502", "Spell-check", created=-85400)
    add_message(R2, "heartbeat", "dispatch:ctx_d0c502", c2, "alive", created=-85000)
    add_message(R2, "worker_done", "dispatch:ctx_d0c502", c2, "Spell-check clean", created=-84100)

    RUNS[R1] = {"id": R1, "objective": ("Shared" if SHARED else NAME) + ": build a live board", "coordinator_handle": COORD_TERM[R1],
                "coordinator_handles": [COORD_TERM[R1], "run:" + R1], "created_at": ts(-1500), "updated_at": ts(-5)}
    add_task("task_e7a101", R1, "T1 evaluate existing tools", "completed",
             created=-1480, completed=-1100,
             result="The existing tools cover 3 of 14 board elements: no lineage, no messages, no replay. Build Phase 1.")
    add_task("task_b2c202", R1, "T2 backend: server.py and SQL module", "dispatched",
             deps=["task_e7a101"], created=-1090)
    add_task("task_5q1m03", R1, "T2a SQL module and schema check", "dispatched", created=-700)
    add_task("task_f3e404", R1, "T3 frontend: board page and animations", "dispatched",
             deps=["task_e7a101"], created=-1085)
    add_task("task_7e5706", R1, "T2b tests against a DB copy", "ready", parent="task_b2c202",
             deps=["task_5q1m03"], created=-650)
    add_task("task_r4v105", R1, "T4 review and QA", "pending", deps=["task_b2c202", "task_f3e404"],
             created=-1080)
    add_task("task_9b0b07", R1, "Smoke probe (mock loop)", "pending", created=-60)

    add_dispatch("ctx_e7a1d1", R1, "task_e7a101", "done", "claude", "opus-5.5", "orca-board/t1-evaluate",
                 created=-1470, completed=-1100, presence="gone")
    add_dispatch("ctx_b2c2d1", R1, "task_b2c202", "ready", "codex", None, "orca-board/t2-backend",
                 created=-1080, presence="working")
    add_dispatch("ctx_5q1md1", R1, "task_5q1m03", "ready", "claude", "sonnet-5.5", "orca-board/t2a-sql",
                 created=-690, creator="ctx_b2c2d1", presence="working")
    add_dispatch("ctx_f3e4d1", R1, "task_f3e404", "stopped", "claude", "opus-5.5", "orca-board/t3-frontend",
                 created=-1075, completed=-900, presence="gone",
                 last_error="agent exited (code 1) before worker_done")
    add_dispatch("ctx_f3e4d2", R1, "task_f3e404", "ready", "claude", "opus-5.5", "orca-board/t3-frontend",
                 created=-890, retry_of="ctx_f3e4d1", presence="working")

    add_gate("gate_g1a001", R1, "task_e7a101", "Install an existing plugin instead of building?",
             ["Install with --approve", "Skip it, build Phase 1", "Ask again after T2"], created=-1095)

    c = "run:" + R1
    add_message(R1, "dispatch", c, "dispatch:ctx_e7a1d1", "T1 evaluate", "Read the existing tools; report coverage.", created=-1470)
    add_message(R1, "status", COORD_TERM[R1].replace("c001", "c001"), "dispatch:ctx_e7a1d1", "ack", created=-1460)
    add_message(R1, "worker_done", term_for("ctx_e7a1d1"), c, "T1 done: build Phase 1",
                "Report in docs/T1.md. <b>this must render as text</b>", created=-1100)
    add_message(R1, "decision_gate", c, "owner", "G1: install an existing plugin?", created=-1095, priority="high")
    add_message(R1, "dispatch", c, "dispatch:ctx_b2c2d1", "T2 backend", created=-1080)
    add_message(R1, "dispatch", c, "dispatch:ctx_f3e4d1", "T3 frontend", created=-1075)
    add_message(R1, "escalation", "dispatch:ctx_f3e4d1", c, "Worker crashed", "agent exited (code 1)", created=-900)
    add_message(R1, "dispatch", c, "dispatch:ctx_f3e4d2", "T3 frontend (retry)", created=-890)
    add_message(R1, "dispatch", "dispatch:ctx_b2c2d1", "dispatch:ctx_5q1md1", "T2a SQL module", created=-690)
    add_message(R1, "question", "dispatch:ctx_5q1md1", "dispatch:ctx_b2c2d1", "Is worker_presence optional?",
                "Older schemas lack it.", created=-400)
    add_message(R1, "status", "dispatch:ctx_b2c2d1", "dispatch:ctx_5q1md1", "Yes, treat as null", created=-380)
    for i, d in enumerate(("ctx_b2c2d1", "ctx_f3e4d2", "ctx_5q1md1")):
        add_message(R1, "heartbeat", "dispatch:" + d, c, "alive", created=-30 + i * 5)

    # Finished work under T1, so "Dim done" folds a subtree into a chip.
    for i, (title, start, end) in enumerate((("T1a read the plugin docs", -1460, -1300),
                                             ("T1b compare features", -1450, -1180))):
        tid, did = "task_e7a1c%d" % i, "ctx_e7a1c%d" % i
        add_task(tid, R1, title, "completed", parent="task_e7a101", created=start - 5, completed=end,
                 result="Notes in docs/T1.md.")
        add_dispatch(did, R1, tid, "done", "claude", "haiku-5.5", "orca-board/t1-notes-%d" % i, created=start,
                     completed=end, presence="gone", creator="ctx_e7a1d1")

    # Health flags, each visible from the start (see the module docstring).
    add_task("task_s7a105", R1, "T5 index the docs search", "dispatched", deps=["task_e7a101"], created=-1000)
    add_dispatch("ctx_s7a1d1", R1, "task_s7a105", "ready", "codex", "gpt-5-codex", "orca-board/t5-search",
                 created=-990, presence="working")
    DISPATCHES["ctx_s7a1d1"]["updated_at"] = iso(-540)  # silent since: no heartbeat, no message
    add_message(R1, "dispatch", c, "dispatch:ctx_s7a1d1", "T5 index the docs search", created=-990)

    add_task("task_e2e106", R1, "Flaky e2e suite", "dispatched", created=-1200)
    prev = None
    for i, (start, end) in enumerate(((-1190, -1100), (-1090, -1010), (-1000, -930), (-920, None))):
        did = "ctx_e2e1d%d" % i
        if end is None:
            add_dispatch(did, R1, "task_e2e106", "ready", "cursor", None, "orca-board/e2e", created=start,
                         retry_of=prev, presence="working")
        else:
            add_dispatch(did, R1, "task_e2e106", "stopped", "cursor", None, "orca-board/e2e", created=start,
                         retry_of=prev, presence="gone", completed=end, last_error="e2e: timeout in login.spec")
        prev = did
    workers.append(prev)

    add_task("task_l1n107", R1, "T6 lint every package", "dispatched", created=-1060)
    add_dispatch("ctx_l1n1d1", R1, "task_l1n107", "ready", "claude", "sonnet-5.5", "orca-board/t6-lint",
                 created=-1050, presence="working")
    workers.append("ctx_l1n1d1")
    pkgs = ("api", "cli", "core", "docs", "editor", "panel", "relay", "server", "sources", "static",
            "tests", "units", "vendor", "worker")
    for i, pkg in enumerate(pkgs):
        tid, did = "task_l1nc%02d" % i, "ctx_l1nc%02d" % i
        start = -1040 + i * 20
        if i < 11:
            end = start + 90 + (i * 37) % 160
            add_task(tid, R1, "Lint package %s" % pkg, "completed", parent="task_l1n107", created=start - 2,
                     completed=end, result="0 warnings.")
            add_dispatch(did, R1, tid, "done", "claude", "haiku-5.5", "orca-board/lint-%s" % pkg, created=start,
                         completed=end, presence="gone", creator="ctx_l1n1d1")
        elif i == 11:
            add_task(tid, R1, "Lint package %s" % pkg, "failed", parent="task_l1n107", created=start - 2,
                     completed=start + 70)
            add_dispatch(did, R1, tid, "stopped", "claude", "haiku-5.5", "orca-board/lint-%s" % pkg,
                         created=start, completed=start + 70, presence="gone", creator="ctx_l1n1d1",
                         last_error="eslint: config not found")
        else:
            add_task(tid, R1, "Lint package %s" % pkg, "dispatched", parent="task_l1n107", created=start - 2)
            add_dispatch(did, R1, tid, "ready", "claude", "haiku-5.5", "orca-board/lint-%s" % pkg,
                         created=start, presence="working", creator="ctx_l1n1d1")
            workers.append(did)
    add_gate("gate_l1n001", R1, "task_l1n107", "Merge the lint fixes without review?",
             ["Merge them", "Open one PR per package"], created=-840, sticky=True)
    add_message(R1, "decision_gate", "dispatch:ctx_l1n1d1", c, "Merge the lint fixes without review?",
                created=-840, task_id="task_l1n107", priority="high")
    for i, d in enumerate(w for w in workers if w not in ("ctx_b2c2d1", "ctx_f3e4d2", "ctx_5q1md1")):
        add_message(R1, "heartbeat", "dispatch:" + d, c, "alive", created=-25 + i * 3)


# ---------------------------------------------------------------- simulation

def sim_loop():
    c = "run:" + R1
    probe_n = 0
    gate_n = 1
    tick = 0
    while True:
        time.sleep(1.0)
        tick += 1
        with LOCK:
            changed = False

            if tick % 3 == 0:
                live = [w for w in workers if DISPATCHES.get(w, {}).get("state") == "ready"]
                if live:
                    w = live[(tick // 3) % len(live)]
                    if (tick // 3) % 4 == 3:
                        m = add_message(R1, "status", "dispatch:" + w, c, "progress: %d%%" % min(95, tick),
                                        "Still working.")
                    else:
                        m = add_message(R1, "heartbeat", term_for(w), c, "alive")
                    emit(R1, "message", m)
                    changed = True

            if tick == 8:
                d = DISPATCHES["ctx_5q1md1"]
                d.update(state="done", stage="done", status="completed", presence="gone",
                         completed_at=iso(), updated_at=iso())
                t = TASKS["task_5q1m03"]
                t.update(status="completed", completed_at=iso(), result="sql.py: 9 queries, schema_ok check added.")
                emit(R1, "message", add_message(R1, "worker_done", "dispatch:ctx_5q1md1", "dispatch:ctx_b2c2d1",
                                                "T2a done", "All queries in one module."))
                emit(R1, "task", t)
                emit(R1, "dispatch", d)
                changed = True

            if tick == 10:
                d = add_dispatch("ctx_7e57d1", R1, "task_7e5706", "starting", "claude", None,
                                 "orca-board/t2b-tests", creator="ctx_b2c2d1", presence="working")
                TASKS["task_7e5706"]["status"] = "dispatched"
                workers.append("ctx_7e57d1")
                emit(R1, "dispatch", d)
                emit(R1, "task", TASKS["task_7e5706"])
                emit(R1, "message", add_message(R1, "dispatch", "dispatch:ctx_b2c2d1", "dispatch:ctx_7e57d1",
                                                "T2b tests"))
                changed = True
            if tick == 12:
                d = DISPATCHES["ctx_7e57d1"]
                d.update(state="ready", updated_at=iso())
                emit(R1, "dispatch", d)

            # decision gates: the seeded one resolves at t=20; then a new one every 50 s
            for g in list(GATES.values()):
                if g["run_id"] == R1 and g["status"] == "pending" and not g.get("_sticky"):
                    age = time.time() - g.get("_opened", START)
                    if age >= 20:
                        g.update(status="resolved", resolution=g["options"][1], resolved_at=ts())
                        emit(R1, "gate", {k: v for k, v in g.items() if not k.startswith("_")})
                        emit(R1, "message", add_message(R1, "status", "owner", c, "Gate resolved: " + g["resolution"]))
                        changed = True
            if tick >= 50 and tick % 50 == 0:
                gate_n += 1
                g = add_gate("gate_g%da%03d" % (gate_n, gate_n), R1, "task_f3e404",
                             "Gate %d: keep the mock screenshots in the repo?" % gate_n, ["Yes", "No, link them"])
                g["_opened"] = time.time()
                emit(R1, "gate", {k: v for k, v in g.items() if not k.startswith("_")})
                emit(R1, "message", add_message(R1, "decision_gate", "dispatch:ctx_f3e4d2", c, "Gate %d opened" % gate_n,
                                                task_id="task_f3e404", priority="high"))
                changed = True

            # smoke probe loop: dispatch at phase 4, finish at phase 10 of a 12 s cycle
            phase = tick % 12
            t = TASKS["task_9b0b07"]
            if phase == 4:
                probe_n += 1
                prev = "ctx_9b0bd%d" % (probe_n - 1) if probe_n > 1 else None
                did = "ctx_9b0bd%d" % probe_n
                d = add_dispatch(did, R1, "task_9b0b07", "starting", "codex", None,
                                 "orca-board/probe", retry_of=prev, presence="working")
                t.update(status="dispatched", completed_at=None, result=None)
                emit(R1, "dispatch", d)
                emit(R1, "task", t)
                emit(R1, "message", add_message(R1, "dispatch", c, "dispatch:" + did, "Probe #%d" % probe_n))
                changed = True
            elif phase == 5 and probe_n:
                d = DISPATCHES["ctx_9b0bd%d" % probe_n]
                d.update(state="ready", updated_at=iso())
                emit(R1, "dispatch", d)
            elif phase == 10 and probe_n:
                did = "ctx_9b0bd%d" % probe_n
                d = DISPATCHES[did]
                if probe_n % 2 == 1:
                    d.update(state="stopped", status="failed", stage="error", presence="gone",
                             last_error="smoke check: SSE stream closed early", completed_at=iso(), updated_at=iso())
                    t.update(status="failed", completed_at=iso(), result=None)
                    m = add_message(R1, "escalation", "dispatch:" + did, c, "Probe #%d failed" % probe_n,
                                    "SSE stream closed early.", priority="high")
                else:
                    d.update(state="done", status="completed", stage="done", presence="gone",
                             completed_at=iso(), updated_at=iso())
                    t.update(status="completed", completed_at=iso(), result="Probe #%d passed." % probe_n)
                    m = add_message(R1, "worker_done", "dispatch:" + did, c, "Probe #%d passed" % probe_n)
                emit(R1, "message", m)
                emit(R1, "task", t)
                emit(R1, "dispatch", d)
                changed = True

            if changed:
                RUNS[R1]["updated_at"] = ts()
                emit_run(R1)
                LOCK.notify_all()


# ---------------------------------------------------------------- history

def history(rid):
    ev = []
    for t in TASKS.values():
        if t["run_id"] != rid:
            continue
        ev.append({"t": norm(t["created_at"]), "kind": "task_created", "seq": None, "ref": t["id"], "data": t})
        if t["completed_at"]:
            ev.append({"t": norm(t["completed_at"]), "kind": "task_completed", "seq": None, "ref": t["id"], "data": t})
    for d in DISPATCHES.values():
        if d["run_id"] != rid:
            continue
        ev.append({"t": norm(d["created_at"]), "kind": "dispatch_started", "seq": None, "ref": d["id"], "data": d})
        if norm(d["updated_at"]) != d["created_at"]:
            ev.append({"t": norm(d["updated_at"]), "kind": "dispatch_updated", "seq": None, "ref": d["id"], "data": d})
    for g in GATES.values():
        if g["run_id"] != rid:
            continue
        clean = {k: v for k, v in g.items() if not k.startswith("_")}
        ev.append({"t": norm(g["created_at"]), "kind": "gate_created", "seq": None, "ref": g["id"], "data": clean})
        if g["resolved_at"]:
            ev.append({"t": norm(g["resolved_at"]), "kind": "gate_resolved", "seq": None, "ref": g["id"], "data": clean})
    for m in MESSAGES:
        if m["run_id"] == rid:
            ev.append({"t": norm(m["created_at"]), "kind": "message", "seq": m["sequence"], "ref": m["id"], "data": m})
    ev.sort(key=lambda e: (e["t"], e["seq"] if e["seq"] is not None else -1))
    return ev


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "OrcaBoardMock/1"

    def log_message(self, format, *args):  # noqa: A002 (base-class signature)
        if os.environ.get("MOCK_VERBOSE"):
            sys.stderr.write("mock: " + format % args + "\n")

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype):
        try:
            with open(path, "rb") as f:
                body = f.read()
        except OSError:
            return self.send_json({"error": "not found"}, 404)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def resolve_run(self, q):
        rid = (q.get("run") or ["active"])[0]
        if rid == "active":
            return max(RUNS, key=lambda r: run_obj(r)["last_activity"] or "")
        return rid if rid in RUNS else None

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        p = u.path
        if p in ("/", "/index.html"):
            return self.send_file(os.path.join(STATIC, "index.html"), "text/html; charset=utf-8")
        if p.startswith("/vendor/"):
            name = os.path.basename(p)
            ctype = "text/javascript; charset=utf-8" if name.endswith(".js") else "text/plain; charset=utf-8"
            return self.send_file(os.path.join(VENDOR, name), ctype)
        if p == "/api/health":
            return self.send_json({"ok": True, "db": "(mock, synthetic data)", "read_only": True,
                                   "schema_ok": True, "missing": []})
        if p == "/api/sources":  # one source: this mock's synthetic data
            return self.send_json({"sources": [{"label": NAME, "kind": "local", "status": "live", "error": None,
                                                "address": None}]})
        if p == "/api/snapshot":
            with LOCK:
                rid = self.resolve_run(q)
                if rid is None:
                    return self.send_json({"error": "unknown run"}, 404)
                n = max(1, min(2000, int((q.get("messages") or ["200"])[0])))
                msgs = [m for m in MESSAGES if m["run_id"] == rid][-n:]
                return self.send_json({
                    "generated_at": ts(), "cursor": cursor(),
                    "runs": sorted((run_obj(r) for r in RUNS), key=lambda r: r["created_at"], reverse=True),
                    "run": run_obj(rid),
                    "tasks": [t for t in TASKS.values() if t["run_id"] == rid],
                    "dispatches": [d for d in DISPATCHES.values() if d["run_id"] == rid],
                    "gates": [{k: v for k, v in g.items() if not k.startswith("_")}
                              for g in GATES.values() if g["run_id"] == rid],
                    "messages": msgs,
                    "stats": mock_stats(rid),
                })
        if p == "/api/history":
            with LOCK:
                rid = self.resolve_run(q)
                if rid is None:
                    return self.send_json({"error": "unknown run"}, 404)
                return self.send_json({"run": run_obj(rid), "events": history(rid)})
        if p == "/api/profiles":
            with LOCK:
                rid = self.resolve_run(q)
                if rid is None:
                    return self.send_json({"error": "unknown run"}, 404)
                window = max(1, min(200, int((q.get("window") or ["20"])[0])))
                return self.send_json(mock_profiles(rid, window))
        if p == "/api/events":
            return self.sse(q)
        return self.send_json({"error": "not found"}, 404)

    def sse(self, q):
        rid = (q.get("run") or ["all"])[0]
        with LOCK:
            if rid == "active":
                rid = self.resolve_run(q)
            since = q.get("since", [None])[0]
            start = len(LOG)
            backlog = []
            if since is not None and since.isdigit():
                backlog = [m for m in MESSAGES if m["sequence"] > int(since)
                           and (rid == "all" or m["run_id"] == rid)]
                # skip log entries already covered by the backlog
                start = len(LOG)
            hello = {"cursor": cursor()}
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        def send(event, data):
            self.wfile.write(("event: %s\ndata: %s\n\n" % (event, json.dumps(data))).encode("utf-8"))

        try:
            self.wfile.write(b"retry: 2000\n\n")
            send("hello", hello)
            for m in backlog:
                send("message", m)
            self.wfile.flush()
            i = start
            while True:
                with LOCK:
                    if i >= len(LOG):
                        LOCK.wait(timeout=15)
                    batch = LOG[i:]
                    i = len(LOG)
                if not batch:
                    self.wfile.write(b": ping\n\n")
                for r, event, payload, _ in batch:
                    if event == "stats" and rid == "all":
                        continue  # like the real server: stats only for one focused run
                    if rid == "all" or r == rid or event == "run":
                        send(event, payload)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            return


def main():
    ap = argparse.ArgumentParser(description="Mock Orca Board API (synthetic data)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("MOCK_PORT", DEFAULT_PORT)))
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--name", default="Mock", help="prefix of the run objectives (two mocks: --name Desktop, --name Remote)")
    ap.add_argument("--shared-runs", action="store_true",
                    help="keep the live run's id and objective the same as other --shared-runs mocks; the other "
                         "run gets an id of its own (without this, a mock with a --name has only ids of its own)")
    a = ap.parse_args()
    global NAME, SHARED
    NAME = a.name[:40] or "Mock"
    SHARED = a.shared_runs
    set_run_ids(NAME, SHARED)
    if a.port == FORBIDDEN_PORT:
        sys.exit("mock_api: port %d belongs to the real server; pick another" % FORBIDDEN_PORT)
    with socket.socket() as s:
        if s.connect_ex((a.host, a.port)) == 0:
            sys.exit("mock_api: port %d is already in use" % a.port)
    seed()
    threading.Thread(target=sim_loop, daemon=True).start()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    srv.daemon_threads = True
    print("mock_api: http://%s:%d/ (synthetic data)" % (a.host, a.port), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
