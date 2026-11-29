# Architecture

For people who want to know how the board works and why it is built the way it is, before trusting it with their
data or contributing to it.

## The pieces

```mermaid
flowchart LR
    db[("~/.orca/orchestration.db<br/>SQLite, WAL")]
    sql["board_sql.py + sql/*.sql<br/>read-only SELECTs"]
    srv["server.py<br/>/api/snapshot<br/>/api/events (SSE)<br/>/api/history<br/>/api/profiles<br/>/api/health"]
    ui["index.html<br/>d3, vendored"]
    worker["orca-panel/ worker<br/>Orca plugin (desktop)"]
    frame["index.html in an Orca frame<br/>sidebar panel, .orcaboard tab"]
    db -- "mode=ro + query_only" --> sql --> srv
    srv -- "HTTP, 127.0.0.1" --> ui
    srv -- "HTTP, 127.0.0.1" --> worker
    worker -- "orca.plugin.request / push" --> frame
```

- **`board_sql.py`** runs the queries in `orca_board/sql/*.sql` and holds the `REQUIRED_COLUMNS` list. It opens
  connections, adds the per-call filters and turns rows into the API's objects. **`redact.py`** masks secrets with
  the patterns in `orca_board/redact.json`.
- **`server.py`** is a standard-library HTTP server. It serves the page and six JSON/SSE endpoints and contains no SQL.
- **`sources.py`** (only with `--source`) reads other board servers for the page: the same GET endpoints, allowlisted,
  over `http.client` and `ssl`, so one board shows several Orcas while the browser talks to its own server only.
- **`index.html`** is the whole front end in one file: HTML, CSS and JavaScript, with d3 7.9.0 vendored in `vendor/`.
  No build step, no CDN.
- **`orca-panel/`** is an optional Orca plugin ([guide](../guides/orca-panel.md)); its manifest is `orca-plugin.json`
  at the repository root. Orca's plugin frames have no network, so the same `index.html` runs in a frame and asks the
  plugin's worker for the API; the worker reads the board servers listed in its Board sources setting (loopback
  `http` or `https` with a host name), allowlisted to the GET endpoints.

## The live loop

The page first loads `/api/snapshot`: every run, plus the focused run's tasks, workers, gates, recent messages and
stats. It then opens `/api/events`, a Server-Sent Events stream. For each stream the server polls the database once a
second for anything past its cursor: messages with a higher `sequence`, and tasks, dispatches, gates and runs whose
timestamps moved. It sends only those rows. The page merges them into its model and animates the difference: a new
message becomes a particle, a task whose status changed flashes or shakes.

Replay uses `/api/history`, every event of one run in time order, and drives the same rendering from a clock instead
of the stream.

**Focus on active work.** By default the tree shows what is running now. Under each parent, the child subtrees that
are completed all through fold into one chip ("4 done"), and their lineage and dependency lines go with them; a click
on the chip shows those tasks dimmed, and the chip stays to fold them again (opened chips stay open while the run is
shown). Active, pending, blocked and failed tasks keep full strength; a failed task is never folded, and a completed
task above active work stays, dimmed, so the path to it remains. Live workers show their run time on the worker line,
ticking every second. **Show done** (off by default, remembered per viewer in `localStorage` when the frame allows it)
draws every task at full strength. All of it is worked out in the page from the same state it draws, by plain
functions between the `board-logic` markers in `index.html` (tested in `orca-panel/test/logic.test.ts`), with the
server's clock live and the scrubber position in replay. So it is the same in a browser and inside Orca, with one
source or several, live and in replay, and changes re-flow with d3 transitions rather than jumping.

**Run times.** A task's run time runs from its first worker's dispatch (`dispatched_at`, else `created_at`) to
`completed_at`, retries included; a waiting task (pending, ready, blocked, or back to ready after a failed worker)
counts how long it has waited. Cards stay quiet: only live workers show a short time on their worker line; the
tooltip, the side panel (start, end, run time, time before the first worker, time on decision gates, and each
worker's run time) and the stats strip (median run time of the done tasks, longest of all) carry the rest.

**Health flags.** Small pills above cards, a count in the stats strip and a list in the side panel, each with a
plain-language reason and the numbers behind it: *stalled* (a live, working worker with no heartbeat, message or
update for longer than a threshold), *long-running* (a live worker past the P95 of finished workers of the same task
title pattern, else the same agent, when there are enough of them), *retry storm*, *fan-out* (too many children
under one parent, or a worker too deep) and *waiting on you* (a decision gate open too long). They are worked out in
the page by the same `board-logic` functions, so they follow the replay position too. The thresholds and baselines
come from `/api/profiles` ([configuration](../reference/configuration.md#health-thresholds)); a board server
without that endpoint (an older version) means the defaults apply and long-running is not flagged. The board only
shows these flags; it never acts on them.

**Agent profiles.** `/api/profiles` is computed on the server because it needs the run history: per agent, the
number of dispatches, the failure rate and the median and P95 run time over the last N runs of that source (20 by
default), the shown run's own numbers next to them, and the slowest kinds of task by P95. It is SQL aggregates on
the read-only connection (window functions for nearest-rank percentiles), cached for 30 s, and opens in the side
panel from the Workers tile of the stats strip or the Health list. Each source is profiled by its own server.

The ideas for health flags and profiles come from [AgentFlow](https://github.com/ClemenceChee/AgentFlow).

## The read-only guarantee

The board must never change Orca's state. That is enforced in layers, so no single mistake can break it:

1. **SQLite read-only mode.** Every connection is opened as `file:<path>?mode=ro` with `uri=True`. SQLite refuses
   writes on such a connection.
2. **`PRAGMA query_only=ON`** on every connection: a second refusal inside SQLite.
3. **SELECT-only SQL in one place.** The queries are the files in `orca_board/sql/`, run only by `board_sql.py`.
   Tests fail on any write keyword or write statement in those files or in the Python sources, and on any SQL or
   `subprocess` use in `server.py`.
4. **No write endpoint.** The server handles `GET` and `HEAD` only and never runs Orca commands.
5. **Tests.** A write attempted through the board's own connection must raise, even after turning `query_only` off.
   The optional live smoke test runs against a backup-API copy of your database, never the original.

Each HTTP request and each SSE client gets its own read-only connection, closed when the request ends or the client
disconnects. SQLite still maintains the WAL `-shm` index next to the database for any reader; the database file is
not modified.

## One SQL source for two readers

The Python server is one reader of Orca's database; the Orca plugin's worker is to become a second one (planned),
reading the desktop's database itself so the plugin needs no server installed. Two copies of the same queries would
drift, so there is one: each query is a file in `orca_board/sql/` (a `--` header saying what it is and what the
reader appends, then the SQL), loaded by `board_sql.py` at import and by the worker from the plugin folder, which is
the repository root, so both read the same bytes. Only the clauses that vary per call stay in code: run, since and id
filters and the ORDER BY lines in `board_sql.py`, and two text placeholders (`{scope}`, `{key}`) in the profile
queries. The redaction patterns are shared the same way, as data in `orca_board/redact.json`, written in the regex
syntax Python and JavaScript both read (`tests/test_redact_data.py` lists the differences and how the file avoids
them). What the readers must agree on is pinned by golden answers in `tests/golden/`: snapshot, history, health,
profiles and a short events sequence from the synthetic fixture, plus redaction cases. `tests/test_golden.py` checks
that the Python server still gives them, `orca-panel/test/redact.test.ts` that JavaScript redacts the cases the same
way; `python3 dev/make_goldens.py` rewrites them after a deliberate change.

## Why read SQLite instead of Orca's API

Orca exposes orchestration through its CLI and runtime. The board reads the database directly instead, because:

- **Read-only can be enforced, not promised.** With `mode=ro` and `query_only`, SQLite itself guarantees the board
  cannot write. An RPC client would rely on every call being harmless.
- **No running Orca needed.** The board works while Orca is closed, on a copy of a database, and for runs that ended
  long ago, which replay needs.
- **Zero dependencies and cheap polling.** One indexed query a second per open tab, with Python's built-in `sqlite3`.
  No client library, no auth tokens, nothing to install.

The cost is coupling to Orca's internal schema, which is not a public API. The board contains that risk: all SQL is in
one file, every column it reads is listed in `REQUIRED_COLUMNS`, and `/api/health` reports drift (`schema_ok`,
`missing`) so a schema change shows up as a clear message rather than a broken page.

## Security model

The board binds `127.0.0.1` and has no authentication: anyone who can reach the port can read every run. It treats all
database text as untrusted and renders it as text, never as HTML. See [remote access](../guides/remote-access.md) and
[SECURITY.md](../../SECURITY.md).
