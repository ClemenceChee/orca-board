# Orca Board panel (experimental)

An Orca worker-panel plugin that shows the Orca Board for one orchestration run in Orca's right sidebar: the
coordinator, its tasks (nested by parent), the workers on each task (sub-workers under the worker that started them),
decision gates, task counts and the newest message subjects. The run picker defaults to the most recently active run.

User guide: [docs/guides/orca-panel.md](../docs/guides/orca-panel.md).

## How it is built

- `src/worker.ts` is the only part that talks to the board server. It reads `GET /api/snapshot`, follows
  `GET /api/events` ([API reference](../docs/reference/api.md)) and posts `board.changed` when the stream reports a
  change. It never opens `orchestration.db` and drops message bodies before anything reaches the panel.
- `src/panel.tsx` draws the tree with Orca components. A components panel cannot frame a web page, so the panel does
  not embed the board page; it draws a compact tree from the same API.
- `src/lineage.ts` builds the tree; `src/protocol.ts` types the panel/worker requests and events.
- `orca-plugin.json` declares `trusted-worker` execution, because the worker makes loopback HTTP requests.

The server address defaults to `http://127.0.0.1:8510`. To point the panel at the synthetic mock
(`python3 dev/mock_api.py`, port 8519), store `baseUrl` in the plugin's storage; only loopback `http` is accepted.

## Requirements

Loading the panel needs a desktop Orca with the plugin service, and your approval of a trusted-worker plugin.
A headless Orca server host has no plugin service, so `plugin dev load` fails there with "Plugin service is not
available on this runtime". `plugin check`, `plugin test` and `plugin shot` also need Orca's plugin runtime files,
which a headless host lacks.

## Develop and check

Run from the repository root:

```sh
node --test 'orca-panel/test/**/*.test.ts'     # plain-Node tests of the tree, SSE parsing and snapshot shaping
orca-ide plugin validate orca-panel
orca-ide plugin check orca-panel               # scenarios in src/panel.check.ts (start dev/mock_api.py first)
orca-ide plugin test orca-panel                # src/panel.test.tsx and src/worker.test.ts
orca-ide plugin dev load orca-panel --approve
```

`orca-ide` is Orca's command-line interface. Tested with Orca 1.4.274.
