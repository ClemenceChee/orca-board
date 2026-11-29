# Orca panel (experimental)

For Orca desktop users who want a compact board inside Orca's right sidebar, and are comfortable loading an
unreleased plugin.

> [!NOTE]
> Experimental. The panel depends on Orca's plugin API, which may change between Orca releases.

## What it is

`orca-panel/` is an Orca worker-panel plugin. It shows one run as a compact tree: the coordinator, its tasks nested by
parent, the workers on each task (sub-workers under the worker that started them), decision gates, task counts and the
newest message subjects.

It talks only to the board server's API (`/api/snapshot` and `/api/events`), never to the database, and drops message
bodies before they reach the panel. Orca's component panels cannot frame a web page, so the panel draws the tree with
Orca components rather than embedding the board.

## Requirements

- A running board server (`orca-board`, default <http://127.0.0.1:8510>).
- **Desktop Orca with the plugin service.** A headless Orca server host cannot load plugins.
- **Your approval of a trusted-worker plugin.** The panel's worker makes HTTP requests to the board on loopback, which
  needs the trusted-worker execution mode. Orca asks you to approve it when you load the plugin.

## Load it

From a clone of the repo, with Orca's CLI:

```sh
orca-ide plugin validate orca-panel
orca-ide plugin dev load orca-panel --approve
```

The panel connects to `http://127.0.0.1:8510`. To use another address, such as the synthetic mock on port 8519, set
`baseUrl` in the plugin's storage; only loopback `http` addresses are accepted.

More detail, including the plugin's own checks: [orca-panel/README.md](../../orca-panel/README.md).
