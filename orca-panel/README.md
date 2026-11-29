# Orca Board plugin (experimental)

The code of the Orca plugin `board-panel` ("Orca Board"). The plugin folder is the repository root: its manifest is
[`../orca-plugin.json`](../orca-plugin.json), so Orca can install it from the repository's Git URL, and its full-board
views load the board's own page, [`../orca_board/static/index.html`](../orca_board/static/index.html), with no copy.

User guide: [docs/guides/orca-panel.md](../docs/guides/orca-panel.md).

## What it contributes

| Contribution | Entry | What it is |
|---|---|---|
| Panel **Orca Board** (`board`, html) | `orca_board/static/index.html` | The full board in the right sidebar |
| Panel **Orca Board (compact)** (`compact`, components) | `orca-panel/src/panel.tsx` | A compact tree drawn with Orca's own controls |
| Custom editor **Orca Board** (`.orcaboard`, isolated frame) | `orca-panel/editor/index.html` | The full board as a main-area tab; the file holds `{"run", "baseUrl"}` |
| Worker (`main`) | `orca-panel/src/worker.ts` | The only part that talks to the board servers |
| Setting **Board sources** (`sources`, multiline string) | | The board servers, one `label = address` per line |

Access requested: `trusted-worker` execution (the worker makes HTTP requests to the board servers) and
`settings:own` (it reads Board sources). Nothing else.

## How it is built

- **`src/worker.ts`** answers both kinds of view and reads the Board sources setting. For the compact panel it reads
  `/api/snapshot` of every source on its own, follows each source's `/api/events` and posts `board.changed`, shaping
  a small snapshot without message bodies. For the full board it hands the requests to `src/relay.ts`. When the
  setting changes it ends the open streams and posts `board.sources.changed`, and the views start over.
- **`src/relay.ts`** holds the address rules (`boardOrigin`: loopback `http` on any port, or `https` with a host
  name, no path, query or credentials), parses the setting (`parseSources`) and is the full board's transport.
  `board.sources` lists the sources. `board.get` makes one GET of an allowlisted endpoint (`/api/health`,
  `/api/snapshot`, `/api/history`, each with only its documented query parameters) on the source the request names
  (or an `.orcaboard` file's `baseUrl`, under the same rules) and returns the answer as the server sent it, in chunks past 200,000 characters (a request answer is
  capped at 1 MiB). `board.stream.open` follows `/api/events` and pushes the events to the frame that asked as
  `board.sse` batches (posts are capped at 200 per 10 s per plugin); `board.stream.keep` is the frame's keep-alive
  and `board.stream.close` ends it. When the stream fails, the frame gets an error and reconnects the way the page
  does after an `EventSource` error: it reloads the snapshot and opens a new stream.
- **The page adapter** is the `boardTransport()` block in `index.html`. Without `window.orca` it returns the
  browser's own `fetch` and `EventSource`, so the served page behaves as before: one server, no source UI. With
  `window.orca` it routes the same calls through the worker for every source: run ids become
  `<source id>~<run id>`, "active" asks every source and opens the newest activity, a run is drawn, followed and
  replayed from its own source, the other sources' run lists stay current by polling, and each source has a status
  (live, reconnecting, unreachable) that the run rail shows. It also reads the `.orcaboard` file (`run`, `source`,
  `baseUrl`) and adds the `orca-frame` and `in-orca` classes (sidebar layout, Orca's theme colours).
- **`editor/`** is the `.orcaboard` editor. Orca gives the editor API only to the declared editor entry, so the
  entry cannot be the board page itself: `editor/boot.js` fetches `orca_board/static/index.html` from the plugin
  folder and mounts it into the editor frame.
- **`src/panel.tsx`**, **`src/lineage.ts`** and **`src/protocol.ts`** are the compact panel, its tree and the typed
  request/event contract.

Board sources defaults to `This desktop = http://127.0.0.1:8510`. A `.orcaboard` file's `source` pins the tab to one
of them and its `baseUrl` to a server of its own.

## Requirements

Loading the plugin needs the Orca desktop app (1.4.248 or newer) and your approval of a trusted-worker plugin. A
headless Orca host has no plugin service, so `plugin dev load` fails there with "Plugin service is not available on
this runtime"; `plugin check`, `plugin test` and `plugin shot` need Orca's plugin runtime files, which a headless host
lacks.

## Develop and check

Run from the repository root:

```sh
node --test 'orca-panel/test/**/*.test.ts'     # plain-Node tests: relay, page adapter, compact tree
orca-ide plugin validate .
orca-ide plugin inspect .
orca-ide plugin check .                        # needs the desktop app; scenarios in src/panel.check.ts
orca-ide plugin test .                         # needs the desktop app; src/panel.test.tsx and src/worker.test.ts
orca-ide plugin dev load .                     # prints the fingerprint, then:
orca-ide plugin dev load . --approve <fingerprint>
python3 dev/mock_api.py --name Desktop & python3 dev/mock_api.py --port 8520 --name Remote &
node dev/orca_frame_sim.mjs                    # the full-board views over two sources, stand-in window.orca
```

`orca-ide` is Orca's command-line interface. Tested with Orca 1.4.274.
