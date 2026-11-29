# Examples

Small, ready-to-copy settings for Orca Board. Each one is checked by a test, so they stay valid as the board
changes. Replace the placeholders (`board.example.ts.net`, `run_0123456789ab`, `Build server`) with your own.

| File | For | Use it |
|---|---|---|
| [`board.orcaboard`](board.orcaboard) | The Orca plugin: the board as a main-area tab, every source, newest active run | Copy into any workspace and open it in Orca |
| [`pinned-run.orcaboard`](pinned-run.orcaboard) | The Orca plugin: a tab pinned to one run on one source | Put a run id from the run rail in `run`, a Board sources label in `source` |
| [`board-sources.txt`](board-sources.txt) | The plugin's **Board sources** setting: this desktop only, desktop plus a remote server, a local server (opt-in), the demo run | Paste one block into Settings → Plugins → Orca Board → Board sources |
| [`thresholds.env`](thresholds.env) | The board server's health thresholds, every key with its default, and the matching `--threshold` line | Keep the lines you change; export it or use it as a systemd `EnvironmentFile=` |
| [`remote-server.md`](remote-server.md) | A board on a remote `orca serve` host over HTTPS on your VPN or proxy (`--allow-host`), and the desktop side | Follow the steps |
| [`service/`](service/) | What `--print-systemd-unit`, `--print-launchd-plist` and `--print-windows-task` print, with a `--source` | Read them, then print your own |

## `.orcaboard` files

A `.orcaboard` file holds a small JSON object; an empty file means the defaults.

| Key | Default | Meaning |
|---|---|---|
| `run` | `"active"` | A run id (looked up on every source), or `active` for the most recently active run |
| `source` | all sources | One Board sources entry, by its label (case does not matter) |
| `baseUrl` | none | A board server of the tab's own, not in Board sources (same address rules) |

More in the [Orca plugin guide](../docs/guides/orca-panel.md#as-a-tab-orcaboard-files).

## Checks

```sh
python3 -m unittest tests.test_examples               # .orcaboard keys, thresholds, service files
node --test orca-panel/test/examples.test.ts          # Board sources blocks and .orcaboard addresses
python3 dev/make_examples.py                          # regenerate service/ after a printer change
```

This folder is documentation only: it is not part of the Python package, and it adds a few kilobytes to the plugin
folder that Orca copies on install.
