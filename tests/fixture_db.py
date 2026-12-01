"""A synthetic orchestration.db for the Orca Board tests.

Everything here is made up. The tables carry exactly the columns board_sql.py reads (REQUIRED_COLUMNS),
written by hand for these tests; this is not Orca's own schema. The data covers every code path of the
board: four runs (active, finished, empty, and one started from inside a worker of the active run), coordinator
handles (one terminal shared by two runs, one a worker's terminal), a task
tree three levels deep with deps, a spawned worker, a retried worker, both timestamp formats, a stale
'working' presence on a settled dispatch, a pending and a resolved gate, every message type with
term_* / run:* / dispatch:* handles plus provenance rows, and HTML/script payloads for the escaping path.

    python3 tests/fixture_db.py /tmp/board.db     # build one by hand, e.g. for `ORCA_BOARD_DB=... server.py`

Timestamps lie in 2025, so rows a test inserts now (DEFAULT CURRENT_TIMESTAMP) are always newer.
"""

import json
import os
import sqlite3
import sys

# ------------------------------------------------------------------------------------------- ids

RUN_ACTIVE = "run_a1a1a1a1a1a1"
RUN_DONE = "run_f0f0f0f0f0f0"
RUN_EMPTY = "run_e0e0e0e0e0e0"
RUN_CHILD = "run_c1c1c1c1c1c1"  # started by worker D3 (task T_UI of RUN_ACTIVE): its coordinator is TERM_W3

TERM_COORD_A = "term_00000000-0000-4000-8000-0000000000a1"
TERM_COORD_A2 = "term_00000000-0000-4000-8000-0000000000a2"
TERM_COORD_F = "term_00000000-0000-4000-8000-0000000000f1"  # coordinates RUN_DONE and RUN_EMPTY
TERM_W1 = "term_00000000-0000-4000-8000-000000000001"  # worker_dispatches.agent_terminal_handle of D1
TERM_W2 = "term_00000000-0000-4000-8000-000000000002"  # only dispatch_contexts.assignee_handle of D2
TERM_W3 = "term_00000000-0000-4000-8000-000000000003"
TERM_W4 = "term_00000000-0000-4000-8000-000000000004"
TERM_W5 = "term_00000000-0000-4000-8000-000000000005"
TERM_STRAY = "term_00000000-0000-4000-8000-00000000ffff"  # resolves to nothing

T_ROOT, T_API, T_UI, T_CSS, T_DOCS, T_LOAD, T_NOTES = ("task_a0000000000%d" % i for i in range(1, 8))
T_F1, T_F2 = "task_f00000000001", "task_f00000000002"
D1, D2, D3, D4, D5 = ("ctx_a0000000000%d" % i for i in range(1, 6))
DF1, DF2 = "ctx_f00000000001", "ctx_f00000000002"
G_RESOLVED, G_PENDING = "gate_a00000000001", "gate_a00000000002"

SCRIPT_SPEC = 'Write the docs.\n\n<script>alert("spec")</script><b>bold stays text</b>'
SCRIPT_BODY = 'API is up. <img src=x onerror=alert(1)><script>alert("body")</script>'
LONG_BODY = "Use cursor pagination. " + "x" * 4500

# ------------------------------------------------------------------------------------------- schema

SCHEMA = """
CREATE TABLE runs (
    id TEXT PRIMARY KEY, objective TEXT, coordinator_handle TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE run_coordinator_handles (
    run_id TEXT NOT NULL, terminal_handle TEXT NOT NULL,
    first_bound_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (run_id, terminal_handle));
CREATE TABLE tasks (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, parent_id TEXT, task_title TEXT, display_name TEXT,
    spec TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', deps TEXT, result TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, completed_at TEXT);
CREATE TABLE dispatch_contexts (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, task_id TEXT, status TEXT NOT NULL DEFAULT 'dispatched',
    assignee_handle TEXT, creator_dispatch_id TEXT, retry_of_dispatch_id TEXT, depth INTEGER,
    dispatched_at TEXT, completed_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE worker_dispatches (
    dispatch_id TEXT PRIMARY KEY, state TEXT, stage TEXT, worktree_id TEXT, agent_terminal_handle TEXT,
    start_options TEXT, last_error TEXT, updated_at TEXT);
CREATE TABLE worker_dock_facts (dispatch_id TEXT PRIMARY KEY, model TEXT);
CREATE TABLE worker_presence (dispatch_id TEXT PRIMARY KEY, presence TEXT, updated_at TEXT);
CREATE TABLE decision_gates (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, task_id TEXT, question TEXT, options TEXT,
    status TEXT NOT NULL DEFAULT 'pending', resolution TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at TEXT);
CREATE TABLE messages (
    id TEXT PRIMARY KEY, run_id TEXT, sequence INTEGER NOT NULL UNIQUE, type TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'normal', from_handle TEXT, to_handle TEXT, thread_id TEXT,
    subject TEXT, body TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE message_dispatch_provenance (message_id TEXT PRIMARY KEY, dispatch_id TEXT, task_id TEXT);
"""


def _agent(name, model=None):
    eff = {"agent": name}
    if model:
        eff["model"] = model
    return json.dumps({"launch": {"effective": eff}})


# ------------------------------------------------------------------------------------------- data

RUNS = [
    # id, objective, coordinator_handle, created_at, updated_at
    (RUN_DONE, "Synthetic: tidy the docs links", TERM_COORD_F, "2025-05-20 08:00:00", "2025-05-20 09:00:00"),
    (RUN_ACTIVE, "Synthetic: build a widget catalogue", TERM_COORD_A, "2025-06-01 09:00:00",
     "2025-06-01 10:00:00"),
    (RUN_EMPTY, "Synthetic: empty run", TERM_COORD_F, "2025-06-02 12:00:00", "2025-06-02 12:00:00"),
    (RUN_CHILD, "Synthetic: theme the catalogue UI", TERM_W3, "2025-06-01 09:45:00", "2025-06-01 09:45:00"),
]

COORD_HANDLES = [
    (RUN_ACTIVE, TERM_COORD_A2, "2025-06-01 09:30:00"),
    (RUN_ACTIVE, TERM_COORD_A, "2025-06-01 09:00:00"),
    (RUN_DONE, TERM_COORD_F, "2025-05-20 08:00:00"),
    (RUN_EMPTY, TERM_COORD_F, "2025-06-02 12:00:00"),
    (RUN_CHILD, TERM_W3, "2025-06-01 09:45:00"),
]

TASKS = [
    # id, run_id, parent_id, task_title, display_name, spec, status, deps, result, created_at, completed_at
    (T_F1, RUN_DONE, None, "Audit links", "Audit links", "List broken links.", "completed", "[]",
     "4 broken links found.", "2025-05-20 08:01:00", "2025-05-20T08:20:00.000Z"),
    (T_F2, RUN_DONE, None, "Fix links", "Fix links", "Fix them.", "completed", json.dumps([T_F1]),
     "All fixed.", "2025-05-20 08:02:00", "2025-05-20 08:45:00"),
    (T_ROOT, RUN_ACTIVE, None, "Widget catalogue", "Widget catalogue", "Build the catalogue.", "dispatched",
     "[]", None, "2025-06-01 09:01:00", None),
    (T_API, RUN_ACTIVE, T_ROOT, "Catalogue API", "Catalogue API", "Serve /widgets.", "completed", "[]",
     "Endpoints live.", "2025-06-01 09:02:00", "2025-06-01T09:40:00.000Z"),
    (T_UI, RUN_ACTIVE, T_ROOT, "Catalogue UI", "Catalogue UI", "List and filter widgets.", "dispatched",
     json.dumps([T_API]), None, "2025-06-01 09:03:00", None),
    (T_CSS, RUN_ACTIVE, T_UI, "UI stylesheet", "UI stylesheet", "Style the list.", "ready",
     json.dumps([T_API]), None, "2025-06-01 09:04:00", None),
    (T_DOCS, RUN_ACTIVE, None, "Catalogue docs", "Catalogue docs", SCRIPT_SPEC, "completed",
     json.dumps([T_API, T_UI]), "Docs written.", "2025-06-01 09:05:00", "2025-06-01 09:50:00"),
    (T_LOAD, RUN_ACTIVE, T_ROOT, "Load test", "Load test", "Hit /widgets hard.", "failed", None,
     "Timed out.", "2025-06-01 09:06:00", "2025-06-01T09:30:00.000Z"),
    (T_NOTES, RUN_ACTIVE, None, None, "Release notes", "Write release notes.", "pending",
     json.dumps([T_DOCS]), None, "2025-06-01 09:07:00", None),
]

DISPATCHES = [
    # id, run_id, task_id, status, assignee_handle, creator, retry_of, depth, dispatched_at, completed_at,
    # created_at
    (DF1, RUN_DONE, T_F1, "completed", None, None, None, 1, "2025-05-20 08:03:00",
     "2025-05-20T08:20:00.000Z", "2025-05-20 08:03:00"),
    (DF2, RUN_DONE, T_F2, "completed", None, None, None, 1, "2025-05-20 08:21:00", "2025-05-20 08:45:00",
     "2025-05-20 08:21:00"),
    (D1, RUN_ACTIVE, T_API, "completed", TERM_W1, None, None, 1, "2025-06-01 09:10:05",
     "2025-06-01T09:40:00.000Z", "2025-06-01 09:10:00"),
    (D2, RUN_ACTIVE, T_UI, "failed", TERM_W2, None, None, 1, "2025-06-01 09:11:00",
     "2025-06-01T09:20:00.000Z", "2025-06-01 09:11:00"),
    (D3, RUN_ACTIVE, T_UI, "dispatched", TERM_W3, None, D2, 1, "2025-06-01 09:21:02", None,
     "2025-06-01 09:21:00"),
    (D4, RUN_ACTIVE, T_CSS, "dispatched", None, D3, None, 2, None, None, "2025-06-01 09:30:00"),
    (D5, RUN_ACTIVE, T_DOCS, "completed", TERM_W5, None, None, 1, "2025-06-01 09:41:00",
     "2025-06-01 09:50:00", "2025-06-01 09:41:00"),
]

WORKERS = [
    # dispatch_id, state, stage, worktree_id, agent_terminal_handle, start_options, last_error, updated_at
    (DF1, "succeeded", "settled", "docs/audit", None, _agent("codex"), None, "2025-05-20T08:20:01.000Z"),
    (DF2, "succeeded", "settled", "docs/fix", None, _agent("claude"), None, "2025-05-20T08:45:01.000Z"),
    (D1, "succeeded", "settled", "catalogue/api", TERM_W1, _agent("claude"), None,
     "2025-06-01T09:40:01.000Z"),
    (D2, "failed", "process_exited", "catalogue/ui", None, _agent("codex"),
     "agent exited (code 1) before worker_done", "2025-06-01T09:20:00.500Z"),
    (D3, "ready", "input_accepted", "catalogue/ui", TERM_W3, _agent("claude"), None,
     "2025-06-01T09:55:00.250Z"),
    (D4, "ready", "input_accepted", "catalogue/css", TERM_W4, "{}", None, "2025-06-01T09:58:00.000Z"),
    (D5, "succeeded", "settled", "catalogue/docs", TERM_W5, _agent("claude"), None,
     "2025-06-01 09:50:02"),
]

DOCK_FACTS = [(D3, "synthetic-model-1")]  # the only model the fixture knows; Orca usually records none

PRESENCE = [
    (DF1, "resting", "2025-05-20 08:20:00"),
    (DF2, "gone", "2025-05-20T08:46:00.000Z"),
    (D1, "working", "2025-06-01 09:39:00"),  # stale: D1 settled long ago
    (D2, "gone", "2025-06-01 09:20:00"),
    (D3, "working", "2025-06-01 09:55:00"),
    (D4, "prompt", "2025-06-01T09:58:00.000Z"),
]

GATES = [
    # id, run_id, task_id, question, options, status, resolution, created_at, resolved_at
    (G_RESOLVED, RUN_ACTIVE, T_ROOT, "Ship dark mode first?", json.dumps(["Yes", "No", "Later"]), "resolved",
     "No", "2025-06-01 09:05:00", "2025-06-01T09:07:30.000Z"),
    (G_PENDING, RUN_ACTIVE, T_CSS, "Design tokens or plain CSS?", json.dumps(["Tokens", "Plain CSS"]),
     "pending", None, "2025-06-01 09:57:00", None),
]

CA, CF = "run:" + RUN_ACTIVE, "run:" + RUN_DONE
MESSAGES = [
    # sequence, run_id, type, priority, from, to, thread_id, subject, body, created_at, (dispatch, task)
    (1, RUN_DONE, "dispatch", "normal", CF, "dispatch:" + DF1, None, "Audit links", "Find broken links.",
     "2025-05-20 08:03:00", (DF1, T_F1)),
    (2, RUN_DONE, "worker_done", "normal", "dispatch:" + DF1, TERM_COORD_F, None, "Audit done", "4 found.",
     "2025-05-20 08:20:00", (DF1, T_F1)),
    (3, RUN_DONE, "dispatch", "normal", TERM_COORD_F, "dispatch:" + DF2, None, "Fix links", "",
     "2025-05-20 08:21:00", (DF2, T_F2)),
    (4, RUN_DONE, "worker_done", "normal", "dispatch:" + DF2, CF, None, "Fixed", "All fixed.",
     "2025-05-20 08:45:00", (DF2, T_F2)),
    (5, RUN_ACTIVE, "decision_gate", "high", CA, "owner", None, "Gate: dark mode first?", "",
     "2025-06-01 09:05:00", None),
    (6, RUN_ACTIVE, "dispatch", "normal", CA, "dispatch:" + D1, None, "Build the API", "Serve /widgets.",
     "2025-06-01 09:10:00", (D1, T_API)),
    (7, RUN_ACTIVE, "status", "normal", TERM_W1, CA, None, "ack", "Starting.", "2025-06-01 09:10:30",
     (D1, T_API)),
    (8, RUN_ACTIVE, "dispatch", "normal", CA, "dispatch:" + D2, None, "Build the UI", "",
     "2025-06-01 09:11:00", (D2, T_UI)),
    (9, RUN_ACTIVE, "question", "normal", "dispatch:" + D1, TERM_COORD_A, "thr_pagination",
     "Pagination style?", "Offset or cursor?", "2025-06-01 09:15:00", (D1, T_API)),
    (10, RUN_ACTIVE, "status", "normal", TERM_COORD_A2, TERM_W1, "thr_pagination", "Cursor", LONG_BODY,
     "2025-06-01 09:16:00", None),
    (11, RUN_ACTIVE, "escalation", "high", TERM_W2, CA, None, "Worker crashed", "agent exited (code 1)",
     "2025-06-01 09:20:00", (D2, T_UI)),
    (12, RUN_ACTIVE, "dispatch", "normal", CA, "dispatch:" + D3, None, "Build the UI (retry)", "",
     "2025-06-01 09:21:00", (D3, T_UI)),
    (13, RUN_ACTIVE, "dispatch", "normal", "dispatch:" + D3, "dispatch:" + D4, None, "Stylesheet", "",
     "2025-06-01 09:30:00", (D4, T_CSS)),
    (14, RUN_ACTIVE, "worker_done", "normal", "dispatch:" + D1, CA, None, "API done", SCRIPT_BODY,
     "2025-06-01 09:40:00", (D1, T_API)),
    (15, RUN_ACTIVE, "dispatch", "normal", CA, "dispatch:" + D5, None, "Write the docs", "",
     "2025-06-01 09:41:00", (D5, T_DOCS)),
    (16, RUN_ACTIVE, "worker_done", "normal", TERM_W5, CA, None, "Docs done", "", "2025-06-01 09:50:00",
     (D5, T_DOCS)),
    (17, RUN_ACTIVE, "heartbeat", "normal", "dispatch:" + D3, CA, None, "alive", "", "2025-06-01 09:55:00",
     None),
    (18, RUN_ACTIVE, "heartbeat", "normal", TERM_STRAY, TERM_W4, None, "alive", "",
     "2025-06-01T09:58:00.000Z", None),
]

# ------------------------------------------------------------------------------------------- expected

ACTIVE_MESSAGE_SEQS = [m[0] for m in MESSAGES if m[1] == RUN_ACTIVE]
MAX_SEQUENCE = max(m[0] for m in MESSAGES)

EXPECTED_STATS_ACTIVE = {
    "tasks": {"total": 7, "done": 2, "failed": 1,
              "by_status": {"completed": 2, "dispatched": 2, "ready": 1, "failed": 1, "pending": 1}},
    "workers": {"total": 5, "active": 2, "retries": 1, "spawned": 1,
                "by_state": {"succeeded": 2, "failed": 1, "ready": 2},
                "by_agent": {"claude": 3, "codex": 1, "unknown": 1}},
    "messages": {"total": 14, "by_type": {"decision_gate": 1, "dispatch": 5, "status": 2, "question": 1,
                                          "escalation": 1, "worker_done": 2, "heartbeat": 2}},
    "gates": {"total": 2, "pending": 1, "resolved": 1, "median_resolve_s": 150},
    # idle_s depends on the clock and is checked separately.
    "time": {"started_at": "2025-06-01 09:00:00", "last_activity": "2025-06-01 09:58:00",
             "elapsed_s": 3480, "first_dispatch_s": 605, "median_task_s": 2490, "median_worker_s": 540},
}


# ------------------------------------------------------------------------------------------- build

def build(path):
    """Create the synthetic database at `path` (which must not exist) and return `path`."""
    if os.path.exists(path):
        raise FileExistsError(path)
    conn = sqlite3.connect(path)
    try:
        conn.executescript(SCHEMA)
        conn.executemany("INSERT INTO runs VALUES (?, ?, ?, ?, ?)", RUNS)
        conn.executemany("INSERT INTO run_coordinator_handles VALUES (?, ?, ?)", COORD_HANDLES)
        conn.executemany("INSERT INTO tasks (id, run_id, parent_id, task_title, display_name, spec, status,"
                         " deps, result, created_at, completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", TASKS)
        conn.executemany("INSERT INTO dispatch_contexts (id, run_id, task_id, status, assignee_handle,"
                         " creator_dispatch_id, retry_of_dispatch_id, depth, dispatched_at, completed_at,"
                         " created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", DISPATCHES)
        conn.executemany("INSERT INTO worker_dispatches VALUES (?, ?, ?, ?, ?, ?, ?, ?)", WORKERS)
        conn.executemany("INSERT INTO worker_dock_facts VALUES (?, ?)", DOCK_FACTS)
        conn.executemany("INSERT INTO worker_presence VALUES (?, ?, ?)", PRESENCE)
        conn.executemany("INSERT INTO decision_gates VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", GATES)
        for seq, run_id, mtype, prio, frm, to, thread, subject, body, created, prov in MESSAGES:
            mid = "msg_%012d" % seq
            conn.execute("INSERT INTO messages (id, run_id, sequence, type, priority, from_handle, to_handle,"
                         " thread_id, subject, body, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                         (mid, run_id, seq, mtype, prio, frm, to, thread, subject, body, created))
            if prov:
                conn.execute("INSERT INTO message_dispatch_provenance VALUES (?, ?, ?)", (mid,) + prov)
        conn.commit()
    finally:
        conn.close()
    return path


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python3 tests/fixture_db.py <new.db>")
    print(build(sys.argv[1]))
