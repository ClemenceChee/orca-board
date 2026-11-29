# Orca Board inside Orca (experimental)

The same board, two ways in. Pick the one that fits how you run Orca:

| You use | Open the board | You need |
|---|---|---|
| **The Orca desktop app** (Windows, macOS, Linux), local or with workspaces on an SSH host | Inside Orca: a right-sidebar panel, or a main-area tab from a `.orcaboard` file | This plugin, plus a running board server |
| **Orca headless only** (`orca serve` on a server, no desktop app) | A system browser at the board's address | Only the board server; reach it over an SSH tunnel, a private VPN or a proxy ([remote access](remote-access.md)) |

Both show the same page, `orca_board/static/index.html`, with every feature: the task tree, dependency edges,
message particles, gate diamonds, the stats strip, the run rail, the side panel, the ticker and the replay
scrubber, live. Inside Orca the plugin's frames load that very file from the plugin folder; only the way it reaches
the server differs.

> [!NOTE]
> Experimental. The plugin depends on Orca's plugin API (Orca 1.4.248 or newer), which may still change.

## What the plugin adds

The plugin installs as `board-panel` (shown as **Orca Board**). It adds:

- **Orca Board**, a right-sidebar panel with the full board.
- **Orca Board (compact)**, a right-sidebar panel with a compact tree drawn with Orca's own controls: the
  coordinator, tasks, workers, gates, counts and the newest message subjects. Handy when the sidebar is narrow.
- **An editor for `.orcaboard` files**: open such a file and the full board fills a main-area tab.

## Requirements

- **A running board server** (`orca-board`, default <http://127.0.0.1:8510>). The plugin only displays what the
  server sends; it never opens Orca's database. Start it with `orca-board` or `python3 server.py`, or keep it running
  as a [service](run-as-a-service.md).
- **The Orca desktop app.** Plugin frames and their worker run only in the desktop app. Orca's browser client
  (`orca serve` opened in a web browser) cannot run them: there, frames get no access to the plugin's own files and no
  connections, and the `.orcaboard` editor opens as plain text with "This editor needs the Orca desktop app". If you
  only use Orca that way, open the board's own address in your browser instead (see the table above).
- **Your approval of a full-access ("trusted-worker") plugin.** The plugin's worker makes HTTP requests to the board
  on loopback, which needs that execution mode. Orca lists what the plugin asks for before you approve: its own
  worker, its own storage, two panels and the `.orcaboard` editor. Nothing else.

## Install

### From the Git URL

In Orca: **Settings → Plugins → Install plugin → Git URL**, then enter

```text
https://github.com/ClemenceChee/orca-board
```

Orca installs the newest version tag (`vX.Y.Z`), or the default branch when there is none, pinned to its exact
commit. To install a branch or tag, add it after `#`, for example `https://github.com/ClemenceChee/orca-board#main`.

> [!IMPORTANT]
> Release `v0.1.0` predates the plugin's manifest at the repository root, so while it is the newest tag, a plain Git
> URL install finds no plugin. Until the next release, install `https://github.com/ClemenceChee/orca-board#main`.

From a terminal, the same:

```sh
orca-ide plugin install ClemenceChee/orca-board@main
```

Orca then asks you to approve the plugin (on the command line it prints `approval_required` and the command to
re-run with `--approve <fingerprint>`). Git URL installs show as **Unverified** with the publisher `clemencechee`,
because the plugin is not listed in an Orca catalog.

The whole repository is the plugin folder: `orca-plugin.json` sits at its root, and its panels point at the board's
own `orca_board/static/` files. A Git install copies the repository's committed files (about 80 files, 3.3 MB, most
of it the screenshots and demo GIF in `docs/`); Orca's limit is 2,000 files and 50 MiB. Orca has no way to leave
files out of a plugin folder.

### From a local folder

From a clone of the repository:

```sh
orca-ide plugin validate .
orca-ide plugin dev load .
```

`dev load` fails with `approval_required` and prints what the plugin would be granted plus the exact command to
re-run, with the fingerprint filled in:

```sh
orca-ide plugin dev load . --approve <fingerprint>
```

The fingerprint is bound to this plugin, its version, its files and its access; a change asks for a new one. The
folder loads as `local.board-panel`. In Orca you can do the same with **Settings → Plugins → Development folders…**.
Load a regular clone, not a Git worktree. A folder counts every file in it except `.git/`, `.orca/` and
`node_modules/`, so untracked files such as Python's `__pycache__/` (left by running the tests) count too.
`orca-ide plugin install <folder>` copies the folder instead of watching it.

`orca-ide` is Orca's command-line interface.

## Use it

### In the right sidebar

Open the right sidebar and pick **Orca Board** (the full board) or **Orca Board (compact)**. The full board follows
the most recently active run; pick another one in its run strip. In a narrow sidebar the runs and the stats become
scrolling strips, so the tree keeps the room; drag and scroll to pan and zoom, and press **Fit** to fit it.

### As a tab: `.orcaboard` files

Create a file named `board.orcaboard` (any name ending in `.orcaboard`) in any workspace and open it. The full board
opens as a main-area tab. The repository has an example at [`orca-panel/board.orcaboard`](../../orca-panel/board.orcaboard).

The file holds a small JSON config. An empty file means the defaults:

```json
{"run": "active"}
```

| Key | Default | Meaning |
|---|---|---|
| `run` | `"active"` | The run to open: a run id, or `active` for the most recently active run |
| `baseUrl` | the plugin's default (`http://127.0.0.1:8510`) | The board server for this tab. Loopback `http` only, such as `http://127.0.0.1:8519` for the synthetic mock ([example](../../orca-panel/mock.orcaboard)); anything else is refused |

Edit and save the file and the tab restarts with the new settings. A file named only `.orcaboard` does not open in
the editor; give it a name.

## SSH-remote workspaces

A common setup: the Orca desktop app on your laptop or desktop, the workspaces on an SSH host (a Linux server running
headless `orca serve`), and the board running on that host next to Orca's database.

The plugin's worker always runs on the **desktop machine**, even when the workspace is on the SSH host. So the
worker reaches the board through a port forward:

1. On the SSH host, run the board: `orca-board` (it listens on `127.0.0.1:8510` there).
2. In Orca, open the **Ports** tab of that workspace and forward remote port `8510` to the desktop's
   `127.0.0.1:8510`. Any SSH tunnel works too: `ssh -N -L 8510:127.0.0.1:8510 user@host`.
3. Open the board in the sidebar or a `.orcaboard` tab. The default `http://127.0.0.1:8510` now reaches the board
   on the host.

If the forward lands on another local port, say `127.0.0.1:18510`:

- start the board on the host with `--allow-host 127.0.0.1:18510`, because the requests then carry that `Host`
  header and the board refuses unknown hosts (DNS-rebinding protection);
- point the plugin at it: put `"baseUrl": "http://127.0.0.1:18510"` in your `.orcaboard` file, or store `baseUrl`
  in the plugin's storage for the sidebar panels.

Without the desktop app (Orca headless only), skip the plugin and open the board in a browser through a tunnel or
VPN: see [remote access](remote-access.md).

## How it works, and what it can reach

- Plugin frames have no network at all: they load only the plugin's own files. The board page notices it runs in a
  frame (`window.orca` is defined there) and sends its requests to the plugin's worker with
  `orca.plugin.request('board.get', …)`; the worker pushes the live event stream back to the frame. In a browser,
  where `window.orca` does not exist, the page uses `fetch` and `EventSource` exactly as before.
- The worker (`orca-panel/src/relay.ts`) reaches only the board's documented GET endpoints (`/api/health`,
  `/api/snapshot`, `/api/history`, and `/api/events` as a stream), only with their documented query parameters, and
  only on a loopback `http` address. It is not a general proxy.
- What you see is what the server sends: the server redacts secrets in text fields (unless it runs with
  `--no-redact`), and the plugin passes its answers through unchanged.
- The compact panel uses the same worker but shapes a smaller snapshot and drops message bodies.

## Develop and check

```sh
node --test 'orca-panel/test/**/*.test.ts'    # relay allowlist and SSE relay, page adapter, compact tree
orca-ide plugin validate .
orca-ide plugin inspect .                      # access requested and content hash
python3 dev/mock_api.py &                      # synthetic board API on 127.0.0.1:8519
node dev/orca_frame_sim.mjs                    # the full-board views with a stand-in window.orca, on :8522
```

`dev/orca_frame_sim.mjs` serves the plugin folder, puts a stand-in `window.orca` into each page and answers it with
the plugin's real relay reading the mock, so the panel and the `.orcaboard` tab can be tried in any browser. It is
not Orca: the real check is loading the plugin in the desktop app. `orca-ide plugin check`, `plugin test`,
`plugin shot` and `plugin dev load` need the desktop app; a headless Orca host answers "Plugin service is not
available on this runtime". More detail: [orca-panel/README.md](../../orca-panel/README.md).
