# Install

For anyone installing Orca Board on Linux, macOS or Windows. The board is one Python package with no dependencies;
every install method below gives you the same `orca-board` command.

You need Python 3.9 or newer (the Python that comes with the macOS Command Line Tools works) and an Orca install that has run at least one orchestration.

## Where the board looks for Orca's database

Orca keeps its runs in `orchestration.db` in its data folder. Without `--db` or `ORCA_BOARD_DB`, the board takes the
first of these that exists:

| Order | Location | Linux | macOS | Windows |
|---|---|---|---|---|
| 1 | Orca's data-folder override, `$ORCA_USER_DATA_PATH` or `$ORCA_USER_DATA` (set inside Orca's own terminals) | yes | yes | yes |
| 2 | Orca's background service (`orca serve`, remote runtimes): `$XDG_DATA_HOME/Orca` if set, else `~/.orca` | `~/.orca` | `~/.orca` | `%USERPROFILE%\.orca` |
| 3 | The Orca desktop app's data folder | `~/.config/orca` (or `$XDG_CONFIG_HOME/orca`) | `~/Library/Application Support/orca` | `%APPDATA%\orca` |

`~/.orca` is confirmed on Linux, and `%APPDATA%\orca\orchestration.db` is confirmed for the Orca desktop app on
Windows (found without `--db`). The macOS locations come from Orca's source code and have not been checked against a
real install yet. If the board says `database not found`, it lists every place it looked; find `orchestration.db` on
your machine and pass it with `--db`:

```sh
orca-board --db "/path/to/orchestration.db"
```

## Linux

```sh
uvx orca-board            # run the latest release once, nothing to install
pipx run orca-board       # the same with pipx
```

To keep it installed (the `orca-board` command lands in `~/.local/bin`):

```sh
uv tool install orca-board      # or: pipx install orca-board
orca-board
```

Without uv or pipx, in a virtual environment:

```sh
python3 -m venv ~/.venvs/orca-board
~/.venvs/orca-board/bin/python -m pip install orca-board
~/.venvs/orca-board/bin/orca-board
```

Get uv from your package manager or <https://docs.astral.sh/uv/getting-started/installation/>, and pipx with
`sudo apt install pipx` (Debian, Ubuntu), `sudo dnf install pipx` (Fedora) or your distribution's equivalent.

## macOS

```sh
uvx orca-board            # or: pipx run orca-board
```

To keep it installed:

```sh
uv tool install orca-board      # or: pipx install orca-board
orca-board
```

uv and pipx are both in Homebrew: `brew install uv` or `brew install pipx`, then `pipx ensurepath`. The Python that
comes with the macOS Command Line Tools (`/usr/bin/python3`, 3.9) works; without them, `uv` fetches a Python by
itself.

Without uv or pipx:

```sh
python3 -m venv ~/.venvs/orca-board
~/.venvs/orca-board/bin/python -m pip install orca-board
~/.venvs/orca-board/bin/orca-board
```

## Windows

In PowerShell or cmd.exe:

```powershell
uvx orca-board            # or: pipx run orca-board
```

To keep it installed:

```powershell
uv tool install orca-board      # or: pipx install orca-board
orca-board
```

Get uv with `winget install astral-sh.uv` (or see the uv docs), and Python from <https://www.python.org/downloads/>
or `winget install Python.Python.3.12`. pipx: `py -m pip install --user pipx`, then `py -m pipx ensurepath` and
open a new terminal.

Without uv or pipx, use the `py` launcher that the python.org installer adds:

```powershell
py -m venv $env:USERPROFILE\.venvs\orca-board
& $env:USERPROFILE\.venvs\orca-board\Scripts\python.exe -m pip install orca-board
& $env:USERPROFILE\.venvs\orca-board\Scripts\orca-board.exe
```

A plain `py -m pip install --user orca-board` works too; then run it as `py -m orca_board`.

If Windows Firewall asks whether Python may accept connections, you can decline: the board listens on `127.0.0.1`
only, which the firewall does not block.

## From source

The same on every system (use `py` instead of `python3` on Windows):

```sh
git clone https://github.com/ClemenceChee/orca-board
cd orca-board
python3 server.py                 # or: python3 -m orca_board
python3 -m unittest -v            # the test suite; needs no Orca install
```

## Check it

Open <http://127.0.0.1:8510>, or ask the server directly:

```sh
curl -s http://127.0.0.1:8510/api/health
```

To keep it running in the background and start it at login, see [run as a service](run-as-a-service.md).
