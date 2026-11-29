# Orca Board

**A live, read-only board of Orca agent orchestration: coordinators, workers, task lineage, message flow and decision gates.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ClemenceChee/orca-board/blob/main/LICENSE)
[![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-blue.svg)](https://www.python.org/)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://github.com/ClemenceChee/orca-board/blob/main/docs/explanation/architecture.md)
[![CI](https://github.com/ClemenceChee/orca-board/actions/workflows/ci.yml/badge.svg)](https://github.com/ClemenceChee/orca-board/actions/workflows/ci.yml)

![Orca Board on synthetic data: message particles fly between nodes, a task completes, another fails, the stats strip updates](https://raw.githubusercontent.com/ClemenceChee/orca-board/main/docs/demo.gif)

## Why

When an [Orca](https://github.com/stablyai/orca) coordinator fans work out to a dozen agents, the terminal tells you
little about who is doing what. Orca Board shows the whole run as one live tree: which task each worker holds, what
they report back, what failed and where a human decision is waiting. It reads Orca's database and never writes to it.

## Features

- **Task tree, left to right**: tasks nest by `parent_id` under the coordinator, with dashed dependency edges.
- **Focus on active work**: finished tasks fold into a small "N done" chip under their parent (click to show them,
  dimmed), live workers show their run time, and **Show done** brings everything back.
- **Health flags and agent profiles**: small flags for stalled, long-running, retried, wide or waiting work, and
  per-agent failure rates and run times over recent runs, both one click from the stats strip.
- **Workers on every task**: agent, model and presence badges, retry counts, and sub-workers that workers started.
- **Motion that means something**: a pulse while busy, a flash on completion, a shake on failure.
- **Message particles by type**: dispatches, reports, questions and escalations, heartbeats.
- **Decision-gate diamonds**: amber while open, settled once resolved.
- **Stats strip**: whole-run totals for tasks, workers, messages, gates and time.
- **Side panel, ticker and replay scrubber**: details on click, the latest events, and a run played back at 1× to 1800× (60× by default).
- **Live over SSE**, dark mode, keyboard navigation, reduced motion. Python standard library only; nothing to install.
- **Inside Orca or in a browser**: inside the Orca desktop app as a sidebar panel or a `.orcaboard` tab, reading this
  desktop's runs itself with no server ([Orca plugin](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/orca-panel.md)),
  and the same page in any browser from the `orca-board` server.

| Side panel | Replay | Dark |
|---|---|---|
| ![Side panel open on a task](https://raw.githubusercontent.com/ClemenceChee/orca-board/main/docs/screenshots/board-panel-1440.png) | ![Replay scrubber halfway through a run](https://raw.githubusercontent.com/ClemenceChee/orca-board/main/docs/screenshots/board-replay-1440.png) | ![Board in dark mode](https://raw.githubusercontent.com/ClemenceChee/orca-board/main/docs/screenshots/board-dark-1440.png) |

## Install

### Orca desktop: install the plugin, done

In the Orca desktop app, open **Settings → Plugins → Install plugin → Git URL**, enter
`https://github.com/ClemenceChee/orca-board` and approve it. Open **Orca Board** in the right sidebar: your runs are
there. No Python, no server, no port: the plugin reads this desktop's Orca data itself, read-only. It also adds a
compact panel and an editor for `.orcaboard` files (the board as a tab). To add a remote Orca's board next to this
desktop's, see [Board sources](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/orca-panel.md#board-sources).

### Headless Orca or a browser: `uvx orca-board`

For an Orca without the desktop app (`orca serve`, remote runtimes) or to use the board in a browser, run the board
server next to Orca. You need Python 3.9+ (the Python that comes with the macOS Command Line Tools works) and an Orca
install that has run at least one orchestration (it creates `orchestration.db`).

```sh
uvx orca-board            # one command, nothing to clone
pipx run orca-board       # the same with pipx
```

Try it without Orca: `uvx orca-board --demo`

To keep it installed: `uv tool install orca-board` or `pipx install orca-board`, then run `orca-board`.

From source:

```sh
git clone https://github.com/ClemenceChee/orca-board && cd orca-board && python3 server.py
```

| | Linux | macOS | Windows |
|---|---|---|---|
| Python | 3.9+ | 3.9+ (the Python that comes with the macOS Command Line Tools works) | 3.9+ |
| Install | `uvx orca-board` or `pipx run orca-board` | the same | the same (or `py -m pip install orca-board`) |
| Orca's database, found by default | `~/.orca/orchestration.db` (confirmed) | `~/.orca/` or `~/Library/Application Support/orca/` | `%USERPROFILE%\.orca\` or `%APPDATA%\orca\` (desktop app, confirmed) |
| Run in the background | `--print-systemd-unit` (systemd) | `--print-launchd-plist` (launchd) | `--print-windows-task` (Task Scheduler) |
| In the CI test matrix | yes | yes | yes |

The macOS database locations come from Orca's source and are not yet confirmed on a real install; if the
board does not find the database, pass `--db PATH`. (The plugin needs no guess: Orca tells it its data folder.)
Per-OS steps: [install](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/install.md).

## Quick start (server and browser)

1. Start it: `orca-board` (or `python3 server.py` in a clone).
2. Open <http://127.0.0.1:8510>. The board follows the most recently active run; pick another in the left rail.
3. Start an orchestration in Orca and watch it fill in.

No Orca run yet? `python3 dev/mock_api.py` serves the board with synthetic data on <http://127.0.0.1:8519>.
Other port: `orca-board --port 8511`. Other database: `orca-board --db PATH`.

> [!WARNING]
> The board has no authentication and listens on `127.0.0.1` only. For access from another machine use an SSH tunnel
> or a private VPN: see [remote access](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/remote-access.md).

### Inside Orca, or in a browser

The board is one page with two ways in:

- **Orca desktop app**: install the plugin from **Settings → Plugins → Install plugin → Git URL** with
  `https://github.com/ClemenceChee/orca-board`. It adds the board as a right-sidebar panel, a compact panel,
  and an editor for `.orcaboard` files (create `board.orcaboard` in any workspace and open it to get the board as a
  tab). It reads this desktop's runs itself (`This desktop = local`, the default of its **Board sources** setting);
  add board servers there to show other Orcas too, for example a remote host's on your VPN. See the
  [Orca plugin guide](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/orca-panel.md) (experimental).
- **Orca headless** (`orca serve` only, no desktop app): open the board in a system browser, through an SSH tunnel,
  a private VPN or a proxy with `--allow-host`: see [remote access](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/remote-access.md).

### One board for several Orcas

Each Orca keeps its own database, so desktop Orca and a remote `orca serve` host each need a board server. Run the
remote host's board as usual, reachable from the desktop over HTTPS on your VPN or proxy (with
`--allow-host board.example.ts.net` there, see [remote access](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/remote-access.md)),
and add it as a source of the desktop's board:

```sh
orca-board --source "Remote=https://board.example.ts.net:8510"
```

Open <http://127.0.0.1:8510>: the run rail has a section per source (**This machine**, **Remote**) with a live /
reconnecting / unreachable dot and a run count, and every run is drawn, followed and replayed from its own Orca. A
desktop Orca that works through a remote runtime may keep its own copies of the remote's runs; the board merges them
by run id and lists such a run once, under **On several sources**, with a badge per source: it is drawn from the copy
with the newest activity, and a click on a badge switches to the other copy. Your browser only talks to the
desktop's board, which reads the remote one with GET requests (allowlisted endpoints only). In the Orca plugin, list
the remote board in Board sources next to `This desktop = local`, or point it at a desktop board server that has
the remote as a source. Details:
[sources](https://github.com/ClemenceChee/orca-board/blob/main/docs/reference/configuration.md#sources).

## Documentation

- [Getting started](https://github.com/ClemenceChee/orca-board/blob/main/docs/getting-started.md): run the mock, learn to read the board, then point it at your Orca.
- Guides: [run as a service](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/run-as-a-service.md) · [remote access](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/remote-access.md) ·
  [inside Orca (experimental)](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/orca-panel.md) · [troubleshooting](https://github.com/ClemenceChee/orca-board/blob/main/docs/guides/troubleshooting.md)
- Reference: [configuration](https://github.com/ClemenceChee/orca-board/blob/main/docs/reference/configuration.md) · [HTTP API](https://github.com/ClemenceChee/orca-board/blob/main/docs/reference/api.md) ·
  [data map](https://github.com/ClemenceChee/orca-board/blob/main/docs/reference/data-map.md)
- Explanation: [architecture and the read-only guarantee](https://github.com/ClemenceChee/orca-board/blob/main/docs/explanation/architecture.md)
- [Changelog](https://github.com/ClemenceChee/orca-board/blob/main/CHANGELOG.md)

Tested with Orca 1.4.274; `/api/health` reports schema drift on other versions.

## Contributing

Bug reports, ideas and pull requests are welcome; read [CONTRIBUTING.md](https://github.com/ClemenceChee/orca-board/blob/main/CONTRIBUTING.md) first. The one hard rule:
the board stays read-only. Questions go to [SUPPORT.md](https://github.com/ClemenceChee/orca-board/blob/main/SUPPORT.md), vulnerabilities to [SECURITY.md](https://github.com/ClemenceChee/orca-board/blob/main/SECURITY.md).
This project follows a [code of conduct](https://github.com/ClemenceChee/orca-board/blob/main/CODE_OF_CONDUCT.md).

```sh
python3 -m unittest -v          # the test suite; needs no Orca install
node --test 'orca-panel/test/**/*.test.ts'   # the Orca plugin: local reader (against tests/golden), relay, page adapter, compact tree
```

## License

[MIT](https://github.com/ClemenceChee/orca-board/blob/main/LICENSE) © 2026 Contextum AI & Data Solutions GmbH. Includes [d3](https://d3js.org) 7.9.0 (ISC, [orca_board/static/vendor/LICENSE-d3](https://github.com/ClemenceChee/orca-board/blob/main/orca_board/static/vendor/LICENSE-d3)).

Orca Board is an independent project. It is not affiliated with or endorsed by the Orca project.
