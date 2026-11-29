# Service examples

What `orca-board` prints to keep the board server running in the background, for a desktop board that also shows a
remote Orca (`--label Desktop --source "Remote=https://board.example.ts.net"`). Print your own rather than copying
these: the printers fill in the paths of your machine.

| File | Printed by | OS |
|---|---|---|
| [`orca-board.service`](orca-board.service) | `orca-board --print-systemd-unit` | Linux (systemd user unit) |
| [`io.github.clemencechee.orca-board.plist`](io.github.clemencechee.orca-board.plist) | `orca-board --print-launchd-plist` | macOS (LaunchAgent) |
| [`orca-board-task.cmd`](orca-board-task.cmd) | `orca-board --print-windows-task` | Windows (Task Scheduler, run in cmd.exe) |

Each printer adds the `--label` and `--source` options you start it with, so the service starts the board with the
same sources:

```sh
uv tool install orca-board      # print from an installed copy, not from uvx
orca-board --label Desktop --source "Remote=https://board.example.ts.net" --print-systemd-unit \
  > ~/.config/systemd/user/orca-board.service
```

How to install, update and remove each one: [run as a service](../../docs/guides/run-as-a-service.md).

## Placeholders

The printers embed the paths of the machine they run on. In these files those paths are replaced, and nothing else
is changed:

| Placeholder | Stands for |
|---|---|
| `/home/you`, `/Users/you`, `C:\Users\you` | your home folder |
| `.local/bin/orca-board`, `...\uv\tools\orca-board\Scripts\pythonw.exe` | the command `uv tool install orca-board` installs |
| `.orca/orchestration.db`, `Library/Application Support/orca/...`, `AppData\Roaming\orca\...` | Orca's database (the board server's default locations) |
| `board.example.ts.net` | your remote board's VPN or proxy name |

## Regenerate

```sh
python3 dev/make_examples.py           # rewrite these files from the current printers
python3 dev/make_examples.py --check   # exit 1 if they are out of date
```

The script runs the real CLI as an installed copy (a throwaway `site-packages` and home folder), then swaps those
throwaway paths for the placeholders above. `tests/test_examples.py` runs the check, so CI fails when a printer
changes and these files do not.
