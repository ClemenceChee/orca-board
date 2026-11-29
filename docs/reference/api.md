# HTTP API reference (v1)

For people building on the board's data (a script, a panel, another UI). The board page and the Orca plugin use
exactly this API; inside Orca the page reaches it through the plugin's worker, which allows only the GET endpoints
below. A change to a field name changes this file in the same commit.

All endpoints are `GET` and return JSON (`application/json; charset=utf-8`), except `/api/events`, which returns SSE.
The server binds `127.0.0.1:${ORCA_BOARD_PORT:-8510}`. The database path is `${ORCA_BOARD_DB:-~/.orca/orchestration.db}`,
opened as `file:<path>?mode=ro` with `uri=True`. `/` (and `/index.html`) serves the page and `/vendor/d3.min.js` the
vendored d3; no other file is served. Text fields are redacted (secrets replaced by markers such as
`[redacted:github-token]`) unless the server runs with `--no-redact`; see [configuration](configuration.md#redaction).
Timestamps are passed through exactly as SQLite stores them (`YYYY-MM-DD HH:MM:SS` UTC text). Every JSON-text column
(`deps`, `options`, `start_options`) is parsed into a real JSON value, and the raw string is used when parsing fails.

### Request checks and errors

Every response carries security headers (CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY`) and none of
the CORS headers, so a page from another origin cannot read the API. `/api/*` responses are `Cache-Control:
no-store`. The checks run in this order:

| Status | When | Body |
|---|---|---|
| `421` | The `Host` header is not `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>` or a host added with `--allow-host` / `ORCA_BOARD_ALLOWED_HOSTS` (DNS-rebinding protection). | Plain text naming the refused host and the `--allow-host` flag that would admit it. |
| `414` | Path plus query string longer than 2048 bytes. | `{"error": "request target too long"}` |
| `400` | A path with `..`, `%`-encoding, a backslash or other characters outside `A-Z a-z 0-9 . _ / -`. | `{"error": "bad path"}` |
| `403` | An `/api/*` request whose `Origin` header is not one of the allowed hosts (`null` included). Requests without `Origin` (curl, scripts) pass. | Plain text naming the refused origin. |
| `404` | Any other path, or an unknown run id. | `{"error": "not found"}` or `{"error": "unknown run"}` |
| `400` | A non-integer `messages` or `since`. | `{"error": "... must be an integer"}` |
| `503` | `/api/events` while 16 streams are already open (`Retry-After: 10`), or a database error. | `{"error": ...}` |

## Handles (how messages map to nodes)

`messages.from_handle` and `messages.to_handle` take these forms:
- `run:<run_id>`: the coordinator of that run.
- `dispatch:<dispatch_id>`: one worker (`dispatch_contexts.id` = `worker_dispatches.dispatch_id`, `ctx_…`).
- `term_<uuid>`: a terminal. The server resolves it in this order: `worker_dispatches.agent_terminal_handle`, then
  `dispatch_contexts.assignee_handle` → that dispatch; `run_coordinator_handles.terminal_handle` or `runs.coordinator_handle` → the coordinator.
- Anything else is `unknown`.

The server adds a resolved `from` and `to` object to every message: `{"kind": "coordinator"|"dispatch"|"unknown", "id": "<run_id or dispatch_id or raw handle>"}`.
When `message_dispatch_provenance` has a row for the message, its `dispatch_id` and `task_id` are added too.

## Objects

```jsonc
Run      { "id", "objective", "coordinator_handle", "coordinator_handles": [str], "created_at", "updated_at",
           "task_counts": { "<status>": int }, "active_workers": int,   // worker_dispatches.state in (starting, ready, stopping)
           "pending_gates": int, "last_activity": str|null }             // max created_at over the run's messages/tasks/dispatches
Task     { "id", "run_id", "parent_id": str|null, "title": str|null, "display_name": str|null, "status",
           "deps": [task_id], "spec", "result": str|null, "created_at", "completed_at": str|null }
Dispatch { "id", "run_id", "task_id", "status",                  // dispatch_contexts.status
           "state", "stage", "last_error": str|null,              // worker_dispatches
           "worktree_id": str|null, "terminal_handle": str|null, "assignee_handle": str|null,
           "creator_dispatch_id": str|null, "retry_of_dispatch_id": str|null, "depth": int|null,
           "agent": str|null, "model": str|null,                  // start_options.launch.effective.*, then worker_dock_facts.model
           "presence": "working"|"resting"|"prompt"|"gone"|null,  // worker_presence
           "dispatched_at", "completed_at", "created_at", "updated_at" }
Gate     { "id", "run_id", "task_id", "question", "options": [any], "status", "resolution": str|null, "created_at", "resolved_at": str|null }
Message  { "id", "run_id", "sequence": int, "type", "priority", "from_handle", "to_handle", "from": Ref, "to": Ref,
           "dispatch_id": str|null, "task_id": str|null, "thread_id": str|null,
           "subject", "body", "created_at" }                       // body capped at 4000 chars, "body_truncated": true when cut
Cursor   { "message_seq": int, "task_ts": str, "dispatch_ts": str, "gate_ts": str }
Stats    { "tasks":    { "total": int, "by_status": {str: int}, "done": int, "failed": int },
           "workers":  { "total": int, "active": int, "by_state": {str: int}, "by_agent": {str: int},
                         "retries": int, "spawned": int },          // retry_of_dispatch_id / creator_dispatch_id set
           "messages": { "total": int, "by_type": {str: int} },
           "gates":    { "total": int, "pending": int, "resolved": int, "median_resolve_s": int|null },
           "time":     { "started_at": str, "last_activity": str|null, "elapsed_s": int|null,   // start -> last activity
                         "idle_s": int|null,                         // last activity -> now, at computation time
                         "first_dispatch_s": int|null, "median_task_s": int|null, "median_worker_s": int|null } }
           // Whole-run totals from aggregate SELECTs, independent of the snapshot's message window.
           // Durations are whole seconds; null when there is nothing to measure.
```

## `GET /api/snapshot?run=<run_id>|active&messages=<N>`

- `run` defaults to `active`: the run with the newest `last_activity`.
- `messages` defaults to 200 (max 2000): the last N messages of that run, oldest first.

```jsonc
{ "generated_at": str, "cursor": Cursor,
  "runs": [Run],                 // every run, newest created_at first
  "run": Run|null,               // the focused run
  "tasks": [Task], "dispatches": [Dispatch], "gates": [Gate], "messages": [Message],
  "stats": Stats|null }          // null when there is no run
```

An unknown run id returns 404 `{"error": "unknown run"}`.

## `GET /api/events?run=<run_id>|all&since=<message_seq>`

SSE. The server polls once a second and sends only what changed since the last poll: messages with `sequence` above the cursor,
plus tasks, dispatches, gates and runs whose timestamps moved past the cursor. `since` sets the starting message cursor; without it
the stream starts at the current maximum. Events:

```text
event: hello      data: {"cursor": Cursor}
event: message    data: Message
event: task       data: Task           (new or changed)
event: dispatch   data: Dispatch       (new or changed)
event: gate       data: Gate           (new or changed)
event: run        data: Run            (new run, or its counts changed)
event: stats      data: Stats          (only with run=<id>: sent when a row of that run changed and the
                                        totals moved; idle_s alone never triggers it)
: ping                                 (comment line every 15 s)
```

With `run=<id>`, only that run's rows are sent, except `run` events, which are always sent so the left rail stays current.

## `GET /api/history?run=<run_id>`

Every event of one run in time order, for the replay scrubber.

```jsonc
{ "run": Run, "events": [ { "t": str, "kind": "task_created"|"task_completed"|"dispatch_started"|"dispatch_updated"
                                          |"gate_created"|"gate_resolved"|"message",
                            "seq": int|null,     // messages.sequence for kind=message
                            "ref": str,          // task, dispatch, gate or message id
                            "data": Task|Dispatch|Gate|Message } ] }
```

Sorted by `t`, then by `seq` when present, so messages keep `messages.sequence` order.

## `GET /api/health`

`{"ok": true, "db": "<path>", "read_only": true, "schema_ok": bool, "missing": [str]}`: `schema_ok` is false when a column the SQL
module needs is missing from the live schema, and `missing` names those columns.
