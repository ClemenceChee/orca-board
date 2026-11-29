"""All SQL for Orca Board. SELECT-only, read-only.

This is the one module that knows Orca's schema. An Orca upgrade that renames a column means fixing
this file (and REQUIRED_COLUMNS) and nothing else.

Read-only is enforced three ways:
  1. the database is opened as ``file:///<absolute path>?mode=ro`` with ``uri=True`` (SQLite refuses writes),
  2. ``PRAGMA query_only=ON`` on every connection,
  3. every statement here is a SELECT (tests/test_board.py checks the source statically).

Timestamps: Orca stores two text formats, ``YYYY-MM-DD HH:MM:SS`` and ``YYYY-MM-DDTHH:MM:SS.sssZ``
(both UTC). Values in API objects are passed through as stored. Comparisons, cursors, ordering and
derived times (``last_activity``, history ``t``) use ``strftime('%Y-%m-%d %H:%M:%f', col)``, which
normalises both formats, so the derived values are ``YYYY-MM-DD HH:MM:SS`` (or with ``.fff``).
"""

import json
import os
import re
import sqlite3
from pathlib import Path, PurePath
from urllib.parse import quote

BODY_CAP = 4000
ACTIVE_STATES = ("starting", "ready", "stopping")

# Every column this module reads, checked against `pragma table_info` at startup and by /api/health.
REQUIRED_COLUMNS = {
    "runs": ["id", "objective", "coordinator_handle", "created_at", "updated_at"],
    "run_coordinator_handles": ["run_id", "terminal_handle", "first_bound_at"],
    "tasks": ["id", "run_id", "parent_id", "task_title", "display_name", "spec", "status", "deps",
              "result", "created_at", "completed_at"],
    "dispatch_contexts": ["id", "run_id", "task_id", "status", "assignee_handle", "creator_dispatch_id",
                          "retry_of_dispatch_id", "depth", "dispatched_at", "completed_at", "created_at"],
    "worker_dispatches": ["dispatch_id", "state", "stage", "worktree_id", "agent_terminal_handle",
                          "start_options", "last_error", "updated_at"],
    "worker_dock_facts": ["dispatch_id", "model"],
    "worker_presence": ["dispatch_id", "presence", "updated_at"],
    "decision_gates": ["id", "run_id", "task_id", "question", "options", "status", "resolution",
                       "created_at", "resolved_at"],
    "messages": ["id", "run_id", "sequence", "type", "priority", "from_handle", "to_handle", "thread_id",
                 "subject", "body", "created_at"],
    "message_dispatch_provenance": ["message_id", "dispatch_id", "task_id"],
}


def _norm(col):
    """SQL expression that normalises a timestamp column of either stored format."""
    return "strftime('%Y-%m-%d %H:%M:%f', {})".format(col)


# --------------------------------------------------------------------------------------------- connect

def sqlite_uri(path):
    """The read-only SQLite URI of `path`: ``file:`` plus the absolute path in POSIX form,
    percent-encoded, so spaces, non-ASCII, ``?``, ``#`` and ``%`` in a path are safe.

    `path` may be a string or a pathlib path; a PureWindowsPath gives the Windows form on any OS:
    ``C:\\Users\\Zoë A\\x.db`` -> ``file:///C:/Users/Zo%C3%AB%20A/x.db?mode=ro``, and a UNC path
    ``\\\\server\\share\\x.db`` -> ``file:////server/share/x.db?mode=ro`` (empty authority, which
    SQLite accepts)."""
    if isinstance(path, PurePath) and not isinstance(path, Path):
        p = path  # a pure path of another OS (tests); it is taken as given
    else:
        p = Path(os.path.expanduser(os.fspath(path))).absolute()
    posix = p.as_posix()
    if not posix.startswith("/"):
        posix = "/" + posix  # C:/x -> /C:/x
    return "file://" + quote(posix, safe="/:") + "?mode=ro"


def connect(path):
    """Open `path` read-only. Every caller (request, SSE client) gets its own connection."""
    conn = sqlite3.connect(sqlite_uri(path), uri=True, timeout=5, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    # A pure function the profile queries group by; it reads and writes nothing.
    conn.create_function("title_pattern", 1, title_pattern, deterministic=True)
    return conn


def missing_columns(conn):
    """`table.column` names from REQUIRED_COLUMNS that the live schema lacks."""
    missing = []
    for table, cols in REQUIRED_COLUMNS.items():
        have = {r["name"] for r in conn.execute("SELECT name FROM pragma_table_info(?)", (table,))}
        if not have:
            missing.append(table)
            continue
        missing.extend("{}.{}".format(table, c) for c in cols if c not in have)
    return missing


def now(conn):
    return conn.execute("SELECT strftime('%Y-%m-%d %H:%M:%S', 'now')").fetchone()[0]


# --------------------------------------------------------------------------------------------- helpers

def _json(value):
    if value is None:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return value


def _secs(ts):
    """'YYYY-MM-DD HH:MM:SS.fff' -> 'YYYY-MM-DD HH:MM:SS'."""
    return ts[:19] if ts else ts


def _run_filter(run_id, alias):
    if run_id is None:
        return "", ()
    return " AND {}.run_id = ?".format(alias), (run_id,)


# --------------------------------------------------------------------------------------------- runs

_RUN_SQL = """
SELECT r.id, r.objective, r.coordinator_handle, r.created_at, r.updated_at,
       (SELECT json_group_array(h.terminal_handle)
          FROM (SELECT terminal_handle FROM run_coordinator_handles
                 WHERE run_id = r.id ORDER BY first_bound_at) h) AS coordinator_handles,
       (SELECT json_group_object(status, n)
          FROM (SELECT status, count(*) AS n FROM tasks WHERE run_id = r.id GROUP BY status)) AS task_counts,
       (SELECT count(*) FROM dispatch_contexts dc
          JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
         WHERE dc.run_id = r.id AND wd.state IN ('starting', 'ready', 'stopping')) AS active_workers,
       (SELECT count(*) FROM decision_gates g
         WHERE g.run_id = r.id AND g.status = 'pending') AS pending_gates,
       (SELECT max(t) FROM (
            SELECT max({m}) AS t FROM messages m WHERE m.run_id = r.id
            UNION ALL SELECT max({t}) FROM tasks t WHERE t.run_id = r.id
            UNION ALL SELECT max({d}) FROM dispatch_contexts d WHERE d.run_id = r.id)) AS last_activity
  FROM runs r
""".format(m=_norm("m.created_at"), t=_norm("t.created_at"), d=_norm("d.created_at"))


def _run(row):
    return {
        "id": row["id"],
        "objective": row["objective"],
        "coordinator_handle": row["coordinator_handle"],
        "coordinator_handles": _json(row["coordinator_handles"]) or [],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "task_counts": _json(row["task_counts"]) or {},
        "active_workers": row["active_workers"],
        "pending_gates": row["pending_gates"],
        "last_activity": _secs(row["last_activity"]),
    }


def runs(conn):
    """Every run, newest created_at first."""
    rows = conn.execute(_RUN_SQL + " ORDER BY " + _norm("r.created_at") + " DESC, r.id DESC")
    return [_run(r) for r in rows]


def run(conn, run_id):
    row = conn.execute(_RUN_SQL + " WHERE r.id = ?", (run_id,)).fetchone()
    return _run(row) if row else None


def active_run_id(conn):
    """The run with the newest last_activity (falls back to newest created_at)."""
    rows = runs(conn)
    if not rows:
        return None
    return max(rows, key=lambda r: (r["last_activity"] or "", r["created_at"] or ""))["id"]


# --------------------------------------------------------------------------------------------- tasks

_TASK_SQL = """
SELECT t.id, t.run_id, t.parent_id, t.task_title, t.display_name, t.status, t.deps, t.spec, t.result,
       t.created_at, t.completed_at,
       max(coalesce({c}, ''), coalesce({k}, '')) AS change_ts
  FROM tasks t
 WHERE 1 = 1
""".format(c=_norm("t.created_at"), k=_norm("t.completed_at"))


def _task(row):
    deps = _json(row["deps"])
    return {
        "id": row["id"],
        "run_id": row["run_id"],
        "parent_id": row["parent_id"],
        "title": row["task_title"],
        "display_name": row["display_name"],
        "status": row["status"],
        "deps": deps if deps is not None else [],
        "spec": row["spec"],
        "result": row["result"],
        "created_at": row["created_at"],
        "completed_at": row["completed_at"],
    }


def tasks(conn, run_id=None, ids=None):
    """Tasks of a run (or all), oldest first; `ids` limits them to those task ids."""
    return [t for t, _ts in _tasks(conn, run_id, None, ids)]


def tasks_since(conn, run_id, since_ts):
    """(Task, change_ts) for tasks whose created_at/completed_at is at or past since_ts."""
    return _tasks(conn, run_id, since_ts, None)


def _tasks(conn, run_id, since_ts, ids):
    sql, args = _TASK_SQL, []
    f, a = _run_filter(run_id, "t")
    sql += f
    args += a
    if ids is not None:
        ids = list(ids)
        if not ids:
            return []
        sql += " AND t.id IN (SELECT value FROM json_each(?))"
        args.append(json.dumps(ids))
    if since_ts is not None:
        sql += " AND change_ts >= ?"
        args.append(since_ts)
    sql += " ORDER BY " + _norm("t.created_at") + ", t.rowid"
    return [(_task(r), r["change_ts"]) for r in conn.execute(sql, args)]


# --------------------------------------------------------------------------------------------- dispatches

_DISPATCH_SQL = """
SELECT dc.id, dc.run_id, dc.task_id, dc.status, wd.state, wd.stage, wd.last_error, wd.worktree_id,
       wd.agent_terminal_handle, dc.assignee_handle, dc.creator_dispatch_id, dc.retry_of_dispatch_id,
       dc.depth,
       json_extract(wd.start_options, '$.launch.effective.agent') AS agent,
       coalesce(json_extract(wd.start_options, '$.launch.effective.model'), df.model) AS model,
       wp.presence, wp.updated_at AS presence_at,
       dc.dispatched_at, dc.completed_at, dc.created_at, wd.updated_at,
       max(coalesce({a}, ''), coalesce({b}, ''), coalesce({c}, ''), coalesce({d}, ''),
           coalesce({e}, '')) AS change_ts
  FROM dispatch_contexts dc
  LEFT JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
  LEFT JOIN worker_dock_facts df ON df.dispatch_id = dc.id
  LEFT JOIN worker_presence wp ON wp.dispatch_id = dc.id
 WHERE 1 = 1
""".format(a=_norm("dc.created_at"), b=_norm("dc.dispatched_at"), c=_norm("dc.completed_at"),
           d=_norm("wd.updated_at"), e=_norm("wp.updated_at"))


def _dispatch(row):
    return {
        "id": row["id"],
        "run_id": row["run_id"],
        "task_id": row["task_id"],
        "status": row["status"],
        "state": row["state"],
        "stage": row["stage"],
        "last_error": row["last_error"],
        "worktree_id": row["worktree_id"],
        "terminal_handle": row["agent_terminal_handle"],
        "assignee_handle": row["assignee_handle"],
        "creator_dispatch_id": row["creator_dispatch_id"],
        "retry_of_dispatch_id": row["retry_of_dispatch_id"],
        "depth": row["depth"],
        "agent": row["agent"],
        "model": row["model"],
        "presence": row["presence"],
        "presence_at": row["presence_at"],
        "dispatched_at": row["dispatched_at"],
        "completed_at": row["completed_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def dispatches(conn, run_id=None):
    """Dispatches of a run (or all), oldest first."""
    return [d for d, _ts in _dispatches(conn, run_id, None)]


def dispatches_since(conn, run_id, since_ts):
    """(Dispatch, change_ts) for dispatches whose context, worker or presence moved at/past since_ts."""
    return _dispatches(conn, run_id, since_ts)


def _dispatches(conn, run_id, since_ts):
    sql, args = _DISPATCH_SQL, []
    f, a = _run_filter(run_id, "dc")
    sql += f
    args += a
    if since_ts is not None:
        sql += " AND change_ts >= ?"
        args.append(since_ts)
    sql += " ORDER BY " + _norm("dc.created_at") + ", dc.rowid"
    return [(_dispatch(r), r["change_ts"]) for r in conn.execute(sql, args)]


# --------------------------------------------------------------------------------------------- gates

_GATE_SQL = """
SELECT g.id, g.run_id, g.task_id, g.question, g.options, g.status, g.resolution, g.created_at,
       g.resolved_at, max(coalesce({c}, ''), coalesce({r}, '')) AS change_ts
  FROM decision_gates g
 WHERE 1 = 1
""".format(c=_norm("g.created_at"), r=_norm("g.resolved_at"))


def _gate(row):
    options = _json(row["options"])
    return {
        "id": row["id"],
        "run_id": row["run_id"],
        "task_id": row["task_id"],
        "question": row["question"],
        "options": options if options is not None else [],
        "status": row["status"],
        "resolution": row["resolution"],
        "created_at": row["created_at"],
        "resolved_at": row["resolved_at"],
    }


def gates(conn, run_id=None):
    """Decision gates of a run (or all), oldest first."""
    return [g for g, _ts in _gates(conn, run_id, None)]


def gates_since(conn, run_id, since_ts):
    """(Gate, change_ts) for gates created or resolved at/past since_ts."""
    return _gates(conn, run_id, since_ts)


def _gates(conn, run_id, since_ts):
    sql, args = _GATE_SQL, []
    f, a = _run_filter(run_id, "g")
    sql += f
    args += a
    if since_ts is not None:
        sql += " AND change_ts >= ?"
        args.append(since_ts)
    sql += " ORDER BY " + _norm("g.created_at") + ", g.rowid"
    return [(_gate(r), r["change_ts"]) for r in conn.execute(sql, args)]


# --------------------------------------------------------------------------------------------- handles

class Resolver:
    """Maps message handles to {"kind", "id"} per the Handles section of docs/API.md."""

    def __init__(self, conn):
        self.term_dispatch = {}
        for r in conn.execute("SELECT dispatch_id, agent_terminal_handle FROM worker_dispatches"
                              " WHERE agent_terminal_handle IS NOT NULL ORDER BY updated_at"):
            self.term_dispatch[r[1]] = r[0]
        self.assignee_dispatch = {}
        for r in conn.execute("SELECT id, assignee_handle FROM dispatch_contexts"
                              " WHERE assignee_handle IS NOT NULL ORDER BY created_at"):
            self.assignee_dispatch[r[1]] = r[0]
        self.term_runs = {}
        for r in conn.execute("SELECT run_id, terminal_handle FROM run_coordinator_handles"
                              " WHERE terminal_handle IS NOT NULL"
                              " UNION SELECT id, coordinator_handle FROM runs"
                              " WHERE coordinator_handle IS NOT NULL"):
            self.term_runs.setdefault(r[1], set()).add(r[0])

    def resolve(self, handle, run_id=None):
        if handle and handle.startswith("run:"):
            return {"kind": "coordinator", "id": handle[4:]}
        if handle and handle.startswith("dispatch:"):
            return {"kind": "dispatch", "id": handle[9:]}
        if handle and handle.startswith("term_"):
            if handle in self.term_dispatch:
                return {"kind": "dispatch", "id": self.term_dispatch[handle]}
            if handle in self.assignee_dispatch:
                return {"kind": "dispatch", "id": self.assignee_dispatch[handle]}
            owners = self.term_runs.get(handle)
            if owners:
                # One terminal can coordinate several runs: prefer the message's own run.
                rid = run_id if run_id in owners else sorted(owners)[-1]
                return {"kind": "coordinator", "id": rid}
        return {"kind": "unknown", "id": handle}


# --------------------------------------------------------------------------------------------- messages

_MSG_SQL = """
SELECT m.id, m.run_id, m.sequence, m.type, m.priority, m.from_handle, m.to_handle, m.thread_id,
       m.subject, m.body, m.created_at, p.dispatch_id AS prov_dispatch_id, p.task_id AS prov_task_id
  FROM messages m
  LEFT JOIN message_dispatch_provenance p ON p.message_id = m.id
 WHERE 1 = 1
"""


def _message(row, resolver):
    body = row["body"] or ""
    cut = len(body) > BODY_CAP
    return {
        "id": row["id"],
        "run_id": row["run_id"],
        "sequence": row["sequence"],
        "type": row["type"],
        "priority": row["priority"],
        "from_handle": row["from_handle"],
        "to_handle": row["to_handle"],
        "from": resolver.resolve(row["from_handle"], row["run_id"]),
        "to": resolver.resolve(row["to_handle"], row["run_id"]),
        "dispatch_id": row["prov_dispatch_id"],
        "task_id": row["prov_task_id"],
        "thread_id": row["thread_id"],
        "subject": row["subject"],
        "body": body[:BODY_CAP],
        "body_truncated": cut,
        "created_at": row["created_at"],
    }


def messages(conn, run_id=None, after_seq=None, last_n=None, resolver=None):
    """Messages ordered by sequence (oldest first). last_n keeps only the newest N."""
    resolver = resolver or Resolver(conn)
    sql, args = _MSG_SQL, []
    f, a = _run_filter(run_id, "m")
    sql += f
    args += a
    if after_seq is not None:
        sql += " AND m.sequence > ?"
        args.append(after_seq)
    if last_n is not None:
        sql = "SELECT * FROM (" + sql + " ORDER BY m.sequence DESC LIMIT ?) ORDER BY sequence"
        args.append(int(last_n))
    else:
        sql += " ORDER BY m.sequence"
    return [_message(r, resolver) for r in conn.execute(sql, args)]


# --------------------------------------------------------------------------------------------- cursor

_CURSOR_SQL = """
SELECT (SELECT coalesce(max(sequence), 0) FROM messages) AS message_seq,
       (SELECT max(max(coalesce({tc}, '')), max(coalesce({tk}, ''))) FROM tasks) AS task_ts,
       (SELECT max(max(coalesce({dc}, '')), max(coalesce({dd}, '')), max(coalesce({dk}, '')))
          FROM dispatch_contexts) AS dc_ts,
       (SELECT max(coalesce({wu}, '')) FROM worker_dispatches) AS wd_ts,
       (SELECT max(coalesce({pu}, '')) FROM worker_presence) AS wp_ts,
       (SELECT max(max(coalesce({gc}, '')), max(coalesce({gr}, ''))) FROM decision_gates) AS gate_ts,
       (SELECT max(max(coalesce({rc}, '')), max(coalesce({ru}, ''))) FROM runs) AS run_ts
""".format(tc=_norm("created_at"), tk=_norm("completed_at"), dc=_norm("created_at"),
           dd=_norm("dispatched_at"), dk=_norm("completed_at"), wu=_norm("updated_at"),
           pu=_norm("updated_at"), gc=_norm("created_at"), gr=_norm("resolved_at"),
           rc=_norm("created_at"), ru=_norm("updated_at"))


def cursor(conn):
    """Current change cursors. Timestamps are normalised ('YYYY-MM-DD HH:MM:SS.fff'), '' when empty.
    'run_ts' is internal to the SSE loop; the API Cursor object carries the other four."""
    r = conn.execute(_CURSOR_SQL).fetchone()
    return {
        "message_seq": r["message_seq"],
        "task_ts": r["task_ts"] or "",
        "dispatch_ts": max(r["dc_ts"] or "", r["wd_ts"] or "", r["wp_ts"] or ""),
        "gate_ts": r["gate_ts"] or "",
        "run_ts": r["run_ts"] or "",
    }


def norm_ts(conn, value):
    """Normalise one stored timestamp the same way the SQL above does."""
    if value is None:
        return None
    return conn.execute("SELECT strftime('%Y-%m-%d %H:%M:%f', ?)", (value,)).fetchone()[0]


# --------------------------------------------------------------------------------------------- history

def history(conn, run_id):
    """Every event of one run in time order: (t, seq, kind, ref, data) sorted by t, then seq."""
    resolver = Resolver(conn)
    out = []

    def add(ts, kind, ref, data, seq=None):
        if ts is None:
            return
        t = norm_ts(conn, ts)
        if t is None:
            return
        out.append((t, seq, kind, ref, data))

    for t in tasks(conn, run_id):
        add(t["created_at"], "task_created", t["id"], t)
        add(t["completed_at"], "task_completed", t["id"], t)
    for d in dispatches(conn, run_id):
        add(d["dispatched_at"] or d["created_at"], "dispatch_started", d["id"], d)
        if d["updated_at"] and d["updated_at"] != (d["dispatched_at"] or d["created_at"]):
            add(d["updated_at"], "dispatch_updated", d["id"], d)
    for g in gates(conn, run_id):
        add(g["created_at"], "gate_created", g["id"], g)
        add(g["resolved_at"], "gate_resolved", g["id"], g)
    for m in messages(conn, run_id, resolver=resolver):
        add(m["created_at"], "message", m["id"], m, seq=m["sequence"])

    # Sorted by t (whole seconds, as emitted), then seq, so messages keep messages.sequence order;
    # the full-precision time breaks remaining ties.
    out.sort(key=lambda e: (_secs(e[0]), e[1] if e[1] is not None else -1, e[0]))
    return [{"t": _secs(t), "kind": kind, "seq": seq, "ref": ref, "data": data}
            for (t, seq, kind, ref, data) in out]


# --------------------------------------------------------------------------------------------- stats

def _secs_between(a, b):
    """SQL for whole seconds from timestamp a to b; julianday() reads both stored formats."""
    return "CAST(round((julianday({b}) - julianday({a})) * 86400) AS INTEGER)".format(a=a, b=b)


def _median(values):
    vals = sorted(v for v in values if v is not None and v >= 0)
    if not vals:
        return None
    mid = len(vals) // 2
    return vals[mid] if len(vals) % 2 else (vals[mid - 1] + vals[mid]) // 2


def stats(conn, run_id):
    """Run totals for the stats strip (docs/API.md, Stats). Counts come from the whole run, not
    from the message window a snapshot carries. SELECT-only, like everything in this module."""
    one = lambda sql, args=(run_id,): conn.execute(sql, args).fetchone()
    pairs = lambda sql: {r[0]: r[1] for r in conn.execute(sql, (run_id,))}

    by_status = pairs("SELECT status, count(*) FROM tasks WHERE run_id = ? GROUP BY status")
    task_durs = [r[0] for r in conn.execute(
        "SELECT " + _secs_between("created_at", "completed_at") + " FROM tasks"
        " WHERE run_id = ? AND status = 'completed' AND completed_at IS NOT NULL", (run_id,))]

    workers = conn.execute(
        "SELECT dc.id, dc.retry_of_dispatch_id, dc.creator_dispatch_id, wd.state,"
        "       json_extract(wd.start_options, '$.launch.effective.agent') AS agent,"
        "       " + _secs_between("coalesce(dc.dispatched_at, dc.created_at)", "dc.completed_at") + " AS dur"
        "  FROM dispatch_contexts dc LEFT JOIN worker_dispatches wd ON wd.dispatch_id = dc.id"
        " WHERE dc.run_id = ?", (run_id,)).fetchall()
    by_state, by_agent = {}, {}
    for w in workers:
        st = w["state"] or "unknown"
        by_state[st] = by_state.get(st, 0) + 1
        ag = w["agent"] or "unknown"
        by_agent[ag] = by_agent.get(ag, 0) + 1

    by_type = pairs("SELECT type, count(*) FROM messages WHERE run_id = ? GROUP BY type")
    gates = conn.execute(
        "SELECT status, " + _secs_between("created_at", "resolved_at") + " AS dur"
        "  FROM decision_gates WHERE run_id = ?", (run_id,)).fetchall()

    t = one("SELECT r.created_at,"
            "       (SELECT max(x) FROM (SELECT max({m}) AS x FROM messages WHERE run_id = r.id"
            "          UNION ALL SELECT max({tc}) FROM tasks WHERE run_id = r.id"
            "          UNION ALL SELECT max({tk}) FROM tasks WHERE run_id = r.id"
            "          UNION ALL SELECT max({d}) FROM dispatch_contexts WHERE run_id = r.id"
            "          UNION ALL SELECT max({g}) FROM decision_gates WHERE run_id = r.id)) AS last,"
            "       (SELECT min({dd}) FROM dispatch_contexts WHERE run_id = r.id) AS first_dispatch,"
            "       strftime('%Y-%m-%d %H:%M:%f', 'now') AS now"
            "  FROM runs r WHERE r.id = ?".format(
                m=_norm("created_at"), tc=_norm("created_at"), tk=_norm("completed_at"),
                d=_norm("created_at"), g=_norm("coalesce(resolved_at, created_at)"),
                dd=_norm("coalesce(dispatched_at, created_at)")))
    if t is None:
        return None
    # _secs_between renders julianday(b) before julianday(a), so the placeholders bind as (b, a).
    secs = lambda a, b: one("SELECT " + _secs_between("?", "?"), (b, a))[0] if a and b else None

    total_tasks = sum(by_status.values())
    active = sum(by_state.get(s, 0) for s in ACTIVE_STATES)
    return {
        "tasks": {"total": total_tasks, "by_status": by_status,
                  "done": by_status.get("completed", 0), "failed": by_status.get("failed", 0)},
        "workers": {"total": len(workers), "active": active, "by_state": by_state, "by_agent": by_agent,
                    "retries": sum(1 for w in workers if w["retry_of_dispatch_id"]),
                    "spawned": sum(1 for w in workers if w["creator_dispatch_id"])},
        "messages": {"total": sum(by_type.values()), "by_type": by_type},
        "gates": {"total": len(gates), "pending": sum(1 for g in gates if g["status"] == "pending"),
                  "resolved": sum(1 for g in gates if g["status"] == "resolved"),
                  "median_resolve_s": _median([g["dur"] for g in gates if g["status"] == "resolved"])},
        "time": {"started_at": t["created_at"], "last_activity": _secs(t["last"]),
                 "elapsed_s": secs(t["created_at"], t["last"]),
                 "idle_s": secs(t["last"], t["now"]),
                 "first_dispatch_s": secs(t["created_at"], t["first_dispatch"]),
                 "median_task_s": _median(task_durs),
                 "median_worker_s": _median([w["dur"] for w in workers])},
    }


# --------------------------------------------------------------------------------------------- profiles
# Agent profiles, slowest task titles and the baselines the page's health flags compare with
# (docs/reference/api.md, Profiles). Percentiles are nearest-rank (the value at rank ceil(p/100 * n) of
# the sorted durations), computed in SQL with window functions, so they are real recorded durations.

_DIGITS = re.compile(r"[0-9]+")


def title_pattern(title):
    """A task title with its numbers taken out, so 'Probe #3' and 'Probe #12' count as one kind of
    task: lower case, each run of digits as '#', white space collapsed, at most 80 characters. The page
    has the same function (titlePattern in index.html); tests check that both agree."""
    if title is None:
        return None
    text = " ".join(_DIGITS.sub("#", str(title).lower()).split())[:80]
    return text or None


_FAILED = "(dc.status = 'failed' OR wd.state = 'failed')"
_FINISHED = ("(dc.completed_at IS NOT NULL OR dc.status IN ('completed', 'failed')"
             " OR wd.state IN ('succeeded', 'failed', 'stopped', 'abandoned', 'stop_unknown'))")

# One row per dispatch of the runs in `win`: who ran it, the kind of task, whether it finished or
# failed, and its run time in whole seconds when it finished well (dispatch start to completed_at).
_DISPATCH_ROWS = """
d AS (
  SELECT dc.id, dc.run_id,
         coalesce(json_extract(wd.start_options, '$.launch.effective.agent'), 'unknown') AS agent,
         title_pattern(coalesce(t.task_title, t.display_name)) AS pattern,
         coalesce(t.task_title, t.display_name) AS title,
         {finished} AS finished, {failed} AS failed,
         CASE WHEN dc.completed_at IS NOT NULL AND NOT {failed}
              THEN {dur} END AS dur
    FROM dispatch_contexts dc
    LEFT JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
    LEFT JOIN tasks t ON t.id = dc.task_id
   WHERE dc.run_id IN (SELECT id FROM win){scope}
)""".format(finished=_FINISHED, failed=_FAILED,
            dur="CAST(round((julianday(dc.completed_at) - julianday(coalesce(dc.dispatched_at, dc.created_at)))"
                " * 86400) AS INTEGER)", scope="{scope}")

# Ranked durations per group, then the counts and the nearest-rank median and P95 of each group.
_GROUP_STATS = """
, ranked AS (
  SELECT {key} AS k, dur, row_number() OVER (PARTITION BY {key} ORDER BY dur) AS rk,
         count(*) OVER (PARTITION BY {key}) AS n
    FROM d WHERE dur IS NOT NULL AND dur >= 0 AND {key} IS NOT NULL
), pct AS (
  SELECT k, max(n) AS samples,
         max(CASE WHEN rk = (n + 1) / 2 THEN dur END) AS median_s,
         max(CASE WHEN rk = (95 * n + 99) / 100 THEN dur END) AS p95_s
    FROM ranked GROUP BY k
)
SELECT g.k, g.dispatches, g.finished, g.failed, g.title, pct.samples, pct.median_s, pct.p95_s
  FROM (SELECT {key} AS k, count(*) AS dispatches, sum(finished) AS finished, sum(failed) AS failed,
               min(title) AS title
          FROM d WHERE {key} IS NOT NULL GROUP BY {key}) g
  LEFT JOIN pct ON pct.k = g.k
"""

# The last `window` runs created at or before the focused run (so an old run is compared with what came
# before it, not with later runs).
_WINDOW = """
WITH win AS (
  SELECT r.id FROM runs r, (SELECT {c} AS c, id FROM runs WHERE id = ?) cur
   WHERE {rc} < cur.c OR ({rc} = cur.c AND r.id <= cur.id)
   ORDER BY {rc} DESC, r.id DESC LIMIT ?
)""".format(c=_norm("created_at"), rc=_norm("r.created_at"))


def _groups(conn, run_id, window, key, only_run=False):
    sql = (_WINDOW + ", " + _DISPATCH_ROWS.format(scope=" AND dc.run_id = ?" if only_run else "")
           + _GROUP_STATS.format(key=key))
    args = [run_id, window] + ([run_id] if only_run else [])
    out = {}
    for r in conn.execute(sql, args):
        finished = r["finished"] or 0
        out[r["k"]] = {
            "dispatches": r["dispatches"], "finished": finished, "failed": r["failed"] or 0,
            "failure_rate": round((r["failed"] or 0) / finished, 3) if finished else None,
            "samples": r["samples"] or 0, "median_s": r["median_s"], "p95_s": r["p95_s"], "title": r["title"]}
    return out


def _nearest_rank(values, p):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    return vals[max(0, -(-p * len(vals) // 100) - 1)]


def profiles(conn, run_id, window=20, min_samples=5, slowest=10):
    """Profiles of the `window` runs up to and including `run_id` (see _WINDOW): per agent and per task
    title pattern, and the numbers of `run_id` alone next to them. Also the run-level figures the
    health thresholds derive from: the widest fan-out and deepest worker of each earlier run, and the
    gaps between heartbeats. None when the run is unknown."""
    if conn.execute("SELECT 1 FROM runs WHERE id = ?", (run_id,)).fetchone() is None:
        return None
    win = conn.execute(_WINDOW + " SELECT r.id, r.created_at FROM runs r WHERE r.id IN (SELECT id FROM win)"
                       " ORDER BY " + _norm("r.created_at"), (run_id, window)).fetchall()
    ids = [r["id"] for r in win]

    agents_all = _groups(conn, run_id, window, "agent")
    agents_run = _groups(conn, run_id, window, "agent", only_run=True)
    agents = []
    for name, row in sorted(agents_all.items(), key=lambda kv: (-kv[1]["dispatches"], kv[0])):
        row = {k: v for k, v in row.items() if k != "title"}
        cur = agents_run.get(name)
        row.update(agent=name, run={k: v for k, v in cur.items() if k != "title"} if cur else None)
        agents.append(row)

    patterns = _groups(conn, run_id, window, "pattern")
    ranked = sorted(((k, v) for k, v in patterns.items() if v["p95_s"] is not None),
                    key=lambda kv: (-kv[1]["p95_s"], -kv[1]["samples"], kv[0]))
    slow = [dict(pattern=k, example=v["title"], dispatches=v["dispatches"], failed=v["failed"],
                 samples=v["samples"], median_s=v["median_s"], p95_s=v["p95_s"]) for k, v in ranked[:slowest]]

    # Fan-out of each earlier run: its widest parent (child tasks of one task, or of the coordinator;
    # workers started by one worker) and its deepest worker.
    fan = conn.execute(
        _WINDOW + """
        SELECT r.id,
               (SELECT max(n) FROM (SELECT count(*) AS n FROM tasks WHERE run_id = r.id
                                     GROUP BY coalesce(parent_id, ''))) AS tasks_wide,
               (SELECT max(n) FROM (SELECT count(*) AS n FROM dispatch_contexts WHERE run_id = r.id
                                       AND creator_dispatch_id IS NOT NULL GROUP BY creator_dispatch_id))
                 AS spawn_wide,
               (SELECT max(depth) FROM dispatch_contexts WHERE run_id = r.id) AS deepest
          FROM runs r WHERE r.id IN (SELECT id FROM win) AND r.id <> ?""", (run_id, window, run_id)).fetchall()
    widths = [max(f["tasks_wide"] or 0, f["spawn_wide"] or 0) for f in fan]
    depths = [f["deepest"] or 0 for f in fan]

    # Gaps between consecutive heartbeats of one sender, in the window's runs.
    gaps = [r[0] for r in conn.execute(
        _WINDOW + """
        SELECT CAST(round((julianday(created_at) - julianday(prev)) * 86400) AS INTEGER) FROM (
          SELECT created_at, lag(created_at) OVER (PARTITION BY run_id, from_handle ORDER BY sequence) AS prev
            FROM messages WHERE type = 'heartbeat' AND run_id IN (SELECT id FROM win))
         WHERE prev IS NOT NULL""", (run_id, window)) if r[0] is not None and r[0] >= 0]

    return {
        "window": {"kind": "runs", "runs": window, "included": len(ids),
                   "from": win[0]["created_at"] if win else None, "to": win[-1]["created_at"] if win else None},
        "agents": agents,
        "slowest": slow,
        "baselines": {
            "agent": {k: {"samples": v["samples"], "p95_s": v["p95_s"]}
                      for k, v in agents_all.items() if v["samples"] >= min_samples},
            "pattern": {k: {"samples": v["samples"], "p95_s": v["p95_s"]}
                        for k, v in patterns.items() if v["samples"] >= min_samples},
        },
        "history": {
            "earlier_runs": len(fan),
            "fanout_p95": _nearest_rank(widths, 95), "depth_p95": _nearest_rank(depths, 95),
            "heartbeat_gaps": len(gaps), "heartbeat_p95_s": _nearest_rank(gaps, 95),
        },
    }
