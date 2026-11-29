# Architecture

For people who want to know how the board works and why it is built the way it is, before trusting it with their
data or contributing to it.

## The pieces

```mermaid
flowchart LR
    db[("~/.orca/orchestration.db<br/>SQLite, WAL")]
    sql["board_sql.py<br/>read-only SELECTs"]
    srv["server.py<br/>/api/snapshot<br/>/api/events (SSE)<br/>/api/history<br/>/api/health"]
    ui["index.html<br/>d3, vendored"]
    worker["orca-panel/ worker<br/>Orca plugin (desktop)"]
    frame["index.html in an Orca frame<br/>sidebar panel, .orcaboard tab"]
    db -- "mode=ro + query_only" --> sql --> srv
    srv -- "HTTP, 127.0.0.1" --> ui
    srv -- "HTTP, 127.0.0.1" --> worker
    worker -- "orca.plugin.request / push" --> frame
```

- **`board_sql.py`** holds every SQL statement and the `REQUIRED_COLUMNS` list. It opens connections and turns rows
  into the API's objects.
- **`server.py`** is a standard-library HTTP server. It serves the page and five JSON/SSE endpoints and contains no SQL.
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

## The read-only guarantee

The board must never change Orca's state. That is enforced in layers, so no single mistake can break it:

1. **SQLite read-only mode.** Every connection is opened as `file:<path>?mode=ro` with `uri=True`. SQLite refuses
   writes on such a connection.
2. **`PRAGMA query_only=ON`** on every connection: a second refusal inside SQLite.
3. **SELECT-only SQL in one module.** All SQL is in `board_sql.py`. A test parses `board_sql.py` and `server.py` and
   fails on any write keyword or write statement, and on any SQL or `subprocess` use in `server.py`.
4. **No write endpoint.** The server handles `GET` and `HEAD` only and never runs Orca commands.
5. **Tests.** A write attempted through the board's own connection must raise, even after turning `query_only` off.
   The optional live smoke test runs against a backup-API copy of your database, never the original.

Each HTTP request and each SSE client gets its own read-only connection, closed when the request ends or the client
disconnects. SQLite still maintains the WAL `-shm` index next to the database for any reader; the database file is
not modified.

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
