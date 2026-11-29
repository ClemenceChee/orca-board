# Run as a service

For people who want the board always on and started at login, on Linux (systemd), macOS (launchd) or Windows (Task
Scheduler). The board itself needs no service manager: each option below just starts `orca-board` for you.

Install it first with `uv tool install orca-board` or `pipx install orca-board` (see [install](install.md)). A copy
started with `uvx` or `pipx run` lives in a temporary environment that can disappear, so the printers below warn when
you run them from one.

Each printer only prints. It writes no file and registers nothing; you save or run what it prints. All three take
`--port` and `--db`, and the printed service uses those values (default: port `8510` and the database the board finds,
see [where the board looks](install.md#where-the-board-looks-for-orcas-database)). They also carry `--label` and
every `--source` (from the flags or `ORCA_BOARD_SOURCES`) into the service's command line, so a desktop board with a
remote source keeps it after a restart:

```sh
orca-board --source "Remote=https://board.example.ts.net:8510" --print-windows-task > orca-board-task.cmd
```

| OS | Printer | Starts | Restarts after a crash |
|---|---|---|---|
| Linux | `orca-board --print-systemd-unit` | at login (or boot, with lingering) | yes |
| macOS | `orca-board --print-launchd-plist` | at login | yes |
| Windows | `orca-board --print-windows-task` | at logon | no |

## Linux: systemd user unit

`orca-board --print-systemd-unit` prints a systemd user unit with the right `ExecStart` for your install. Write it to
your user unit directory and start it:

```sh
mkdir -p ~/.config/systemd/user
orca-board --print-systemd-unit > ~/.config/systemd/user/orca-board.service
systemctl --user daemon-reload
systemctl --user enable --now orca-board
```

Check it: `systemctl --user status orca-board`, or `curl -s http://127.0.0.1:8510/api/health`.
Logs: `journalctl --user -u orca-board -f`.

To start it at boot rather than at login, enable lingering for your user: `loginctl enable-linger "$USER"`.

### The unit in the repo

`systemd/orca-board.service` in the repo is the unit `--print-systemd-unit` prints for an `orca-board` command in
`~/.local/bin` (where `uv tool install` and `pipx install` put it) and the default database `~/.orca/orchestration.db`.
`ExecStart` is the one line to edit:

- `orca-board` installed elsewhere: set `ExecStart` to the output of `command -v orca-board`.
- Running from a clone: `ExecStart=/usr/bin/env python3 /path/to/your/clone/server.py`.

```sh
cp systemd/orca-board.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now orca-board
```

The printed unit differs from the repo copy only in `ExecStart` (plus a `PYTHONPATH` line when printed from a clone),
and in `ORCA_BOARD_PORT`, `ORCA_BOARD_DB` and
`ReadWritePaths` when you pass `--port` or `--db`. A test keeps the two in step.

### What the unit does

- Runs the server on `127.0.0.1:8510` (change it with `Environment=ORCA_BOARD_PORT=…`) and restarts it on failure.
- Sandboxes it: the filesystem is read-only to the service except the database's folder (`~/.orca` by default).
  SQLite needs that folder writable for the `-shm` index any reader of a WAL database keeps; the database file itself
  is opened read-only.
- Caps memory at 256 MB and blocks privilege escalation.

### Update or remove

After upgrading (`uv tool upgrade orca-board` or `pipx upgrade orca-board`): `systemctl --user restart orca-board`.

To remove it:

```sh
systemctl --user disable --now orca-board
rm ~/.config/systemd/user/orca-board.service
systemctl --user daemon-reload
```

## macOS: launchd agent

`orca-board --print-launchd-plist` prints a LaunchAgent: it starts the board when you log in and starts it again if it
exits with an error. Save it under `~/Library/LaunchAgents` and load it:

```sh
mkdir -p ~/Library/LaunchAgents
orca-board --print-launchd-plist > ~/Library/LaunchAgents/io.github.clemencechee.orca-board.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.clemencechee.orca-board.plist
```

Check it: `launchctl print gui/$(id -u)/io.github.clemencechee.orca-board`, or
`curl -s http://127.0.0.1:8510/api/health`. Logs: `~/Library/Logs/orca-board.log`.

The plist names the absolute path of your `orca-board` command (or of Python and `-m orca_board` when started that
way) and sets `ORCA_BOARD_PORT` and `ORCA_BOARD_DB`. Edit those values in the file, or print it again with other
`--port` and `--db`.

If the log shows `operation not permitted` reading the database, macOS privacy protection is blocking the folder: give
the program in `ProgramArguments` Full Disk Access in System Settings › Privacy & Security, or pass a `--db` outside
the protected folders.

After upgrading: `launchctl kickstart -k gui/$(id -u)/io.github.clemencechee.orca-board`.

To remove it:

```sh
launchctl bootout gui/$(id -u)/io.github.clemencechee.orca-board
rm ~/Library/LaunchAgents/io.github.clemencechee.orca-board.plist
```

## Windows: scheduled task at logon

`orca-board --print-windows-task` prints two commands for cmd.exe. The first creates a task named `Orca Board` that
starts the board when you log on, with `pythonw.exe` so no console window stays open. The second lifts the limits
Windows gives a new task: it would otherwise be stopped after 72 hours and not start on battery power.

```bat
orca-board --print-windows-task > orca-board-task.cmd
type orca-board-task.cmd
orca-board-task.cmd
```

The task runs as you and is not elevated. Some Windows editions only allow creating a logon task from an elevated
prompt: if `schtasks` answers `Access is denied`, run the `.cmd` file from a cmd.exe opened with Run as administrator.

Start it now without logging off: `schtasks /Run /TN "Orca Board"`. Check it: `curl.exe -s
http://127.0.0.1:8510/api/health`. The task has no log; run `orca-board` in a terminal to see its messages.

A scheduled task does not restart a crashed board on its own; log off and on, or `schtasks /Run` it again.

`schtasks` accepts a command of at most 261 characters, so a long install path can be too long; the printer warns when
it is. Then create the task in PowerShell instead, with the program and arguments the printed `/TR` shows:

```powershell
$action  = New-ScheduledTaskAction -Execute "C:\path\to\pythonw.exe" -Argument "-m orca_board --port 8510"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$limits  = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "Orca Board" -Action $action -Trigger $trigger -Settings $limits
```

To remove it: `schtasks /Delete /TN "Orca Board" /F`.

A lighter alternative with no task at all: a shortcut in your Startup folder (`Win+R`, `shell:startup`) whose target is
`pythonw.exe -m orca_board`, with the full path of the `pythonw.exe` next to your install's `python.exe`.
