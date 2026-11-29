# Configuration reference

For anyone running the board with non-default settings. Command-line flags take precedence over environment variables.

## Command line

```text
orca-board [--port PORT] [--db PATH] [--allow-host HOST]... [--no-redact]
           [--once [--run RUN_ID]] [--version]
           [--print-systemd-unit | --print-launchd-plist | --print-windows-task]
```

From a clone, `python3 server.py` takes the same flags.

| Flag | Meaning |
|---|---|
| `--port PORT` | Port to listen on. Default `8510`. Example: `orca-board --port 8511`. |
| `--db PATH` | Orca database to read. Default: the first that exists of Orca's data folders for your OS, `~/.orca/orchestration.db` first; see [where the board looks](../guides/install.md#where-the-board-looks-for-orcas-database). |
| `--once` | Print one snapshot of the active run as JSON (the `/api/snapshot` shape) and exit. |
| `--run RUN_ID` | With `--once`: the run to print instead of the active one. |
| `--allow-host HOST` | Also answer requests whose `Host` header is `HOST`. Repeatable. `name:port` allows that port only; a bare `name` allows any port. Use it when the browser reaches the board under another name or port, for example an SSH tunnel on local port 8511 (`--allow-host localhost:8511 --allow-host 127.0.0.1:8511`) or a VPN name. No schemes, paths or wildcards. See [host check](#host-check). |
| `--no-redact` | Send secrets found in Orca data (tokens, keys, passwords) as they are, instead of masking them. Prints a warning at startup. See [redaction](#redaction). |
| `--version` | Print the version and exit. |
| `--print-systemd-unit` | Linux: print a systemd user unit for this install and exit. See [run as a service](../guides/run-as-a-service.md). |
| `--print-launchd-plist` | macOS: print a LaunchAgent plist for `~/Library/LaunchAgents` and exit. |
| `--print-windows-task` | Windows: print the cmd.exe commands that create a scheduled task starting the board at logon, and exit. |

The three printers only print: they write no file and register nothing. Only one can be given at a time.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `ORCA_BOARD_PORT` | `8510` | Port to listen on. |
| `ORCA_BOARD_DB` | Orca's data folder, see `--db` | Database to read. |
| `ORCA_BOARD_LOG` | unset | `1` logs each request to stderr. |
| `ORCA_BOARD_ALLOWED_HOSTS` | unset | Comma-separated extra hosts, as for `--allow-host`; both are combined. Example: `ORCA_BOARD_ALLOWED_HOSTS=board.example,localhost:8511`. |

## Bind address

The server binds `127.0.0.1` only. There is no flag or variable to change this: the board has no authentication, so
listening on other interfaces would publish your runs. For access from another machine, see
[remote access](../guides/remote-access.md).

## Host check

The board answers only requests addressed to it by a loopback name with its own port: `Host: 127.0.0.1:<port>`,
`localhost:<port>` or `[::1]:<port>`. Any other `Host` gets `421 Misdirected Request` with a short plain-text note
that names the refused host and the flag to add, and no data (the first refusal of each host is also logged to
stderr). This stops DNS-rebinding attacks from web pages in your browser. Requests to `/api/*` that carry an `Origin` header must come
from one of the same hosts, or they get `403`. The board sends no CORS headers, so no other site can read the API.

If you reach the board through a tunnel on another local port, or through a proxy under another name, add that
host with `--allow-host` or `ORCA_BOARD_ALLOWED_HOSTS`. More: [security model](../explanation/security.md).

## Redaction

On by default. Every text the API returns (task titles, specs and results, worker errors, gate questions and
resolutions, message subjects and bodies, run objectives) and the output of `--once` are scanned for secret-shaped
strings, and each match is replaced with a marker such as `[redacted:github-token]`. Recognised: GitHub tokens,
OpenAI and Anthropic keys, AWS access keys and secret keys, Slack tokens, Google API keys, JWTs, PEM private keys,
`Bearer` tokens, `user:password@` in URLs, and values of keys named like `*TOKEN*`, `*SECRET*`, `*PASSWORD*` or
`*API_KEY*`. It is pattern matching, so a secret without a recognisable shape is not caught. The database is never
changed. `--no-redact` turns it off.

## Limits

| Limit | Value | Over the limit |
|---|---|---|
| Concurrent `/api/events` streams | 16 | `503` with `Retry-After: 10` |
| Request path plus query string | 2048 bytes | `414` |
| `messages=` on `/api/snapshot` | 0 to 2000 | clamped |
| Idle connection, or a stream whose client stopped reading | 30 s | connection closed |

## Exit status

| Status | Meaning |
|---|---|
| `0` | Clean shutdown (Ctrl+C, or SIGTERM from a service manager), or `--once`, `--version` or a `--print-…` flag succeeded. |
| `1` | The database does not exist (without `--db`, the message lists every place the board looked) or cannot be read. |
| `2` | The port is already in use, the OS does not let the board use it (for example a port Windows reserved), or a flag or variable has an invalid value (such as a bad `--allow-host`). |

## Startup checks

Before binding, the server checks that the port is free. It then compares the columns it needs (`REQUIRED_COLUMNS` in
`board_sql.py`) with the live schema and warns about any that are missing; `/api/health` reports the same.
