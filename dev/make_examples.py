#!/usr/bin/env python3
"""Regenerate examples/service/ from the real `orca-board --print-*` printers.

    python3 dev/make_examples.py           # rewrite the files
    python3 dev/make_examples.py --check   # exit 1 if a file differs (tests/test_examples.py runs this)

The printers embed the paths of the machine they run on (the Python, the `orca-board` command, the home folder,
the database). To get the same text everywhere, this script runs the CLI as an installed copy would run: it copies
the orca_board package into a throwaway `site-packages`, starts it through a stand-in `orca-board` console script
under a throwaway home folder, and then replaces those throwaway paths with placeholders (`/home/you`,
`/Users/you`, `C:\\Users\\you`, ...). Only those paths are replaced; every other byte is what the printer wrote.
"""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "examples", "service")

# The example's own sources, as a desktop board that also shows a remote Orca would have them.
SOURCE_ARGS = ["--label", "Desktop", "--source", "Remote=https://board.example.ts.net"]

# file name -> (printer flag, OS, database below the home folder, placeholder home, placeholder Python)
SERVICES = {
    "orca-board.service": (
        "--print-systemd-unit", "linux", [".orca", "orchestration.db"], "/home/you", None),
    "io.github.clemencechee.orca-board.plist": (
        "--print-launchd-plist", "macos", ["Library", "Application Support", "orca", "orchestration.db"],
        "/Users/you", None),
    "orca-board-task.cmd": (
        "--print-windows-task", "windows", ["AppData", "Roaming", "orca", "orchestration.db"],
        "C:\\Users\\you", "C:\\Users\\you\\AppData\\Roaming\\uv\\tools\\orca-board\\Scripts\\pythonw.exe"),
}

CONSOLE_SCRIPT = """\
import sys
sys.path.insert(0, %r)
from orca_board.server import main
sys.exit(main())
"""


def _run(flag, db, home, tmp):
    """Run the stand-in console script with one printer flag; returns its stdout."""
    site = os.path.join(tmp, "lib", "site-packages")
    if not os.path.isdir(os.path.join(site, "orca_board")):
        shutil.copytree(os.path.join(ROOT, "orca_board"), os.path.join(site, "orca_board"),
                        ignore=shutil.ignore_patterns("__pycache__"))
    script = os.path.join(home, ".local", "bin", "orca-board")
    os.makedirs(os.path.dirname(script), exist_ok=True)
    with open(script, "w", encoding="utf-8") as f:
        f.write(CONSOLE_SCRIPT % site)
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("ORCA_BOARD_", "ORCA_USER_DATA", "PYTHON"))}
    env.update(HOME=home, USERPROFILE=home, PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8")
    out = subprocess.run([sys.executable, script, flag, "--db", db] + SOURCE_ARGS, cwd=home, env=env,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    return out.stdout.decode("utf-8").replace("\r\n", "\n")


def render():
    """{file name: text} for examples/service/, freshly printed by the CLI."""
    files = {}
    tmp = tempfile.mkdtemp(prefix="orca-board-examples-")
    try:
        tmp = os.path.realpath(tmp)
        for name, (flag, _os, db_parts, home_ph, python_ph) in SERVICES.items():
            home = os.path.join(tmp, "home-" + _os)
            os.makedirs(home, exist_ok=True)
            db = os.path.join(home, *db_parts)
            text = _run(flag, db, home, tmp)
            if python_ph:
                text = text.replace(sys.executable, python_ph)
                sep = "\\"
            else:
                sep = "/"
            # Longest first, so the database path is replaced before its home folder.
            for real, ph in ((db, sep.join([home_ph] + db_parts)), (home, home_ph)):
                text = text.replace(real, ph)
            if tmp in text or sys.executable in text:
                raise SystemExit("make_examples: a machine-specific path is left in %s" % name)
            files[name] = text
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return files


def main(argv=None):
    ap = argparse.ArgumentParser(description="Regenerate examples/service/ from the orca-board printers.")
    ap.add_argument("--check", action="store_true", help="only compare; exit 1 if a file is out of date")
    args = ap.parse_args(argv)
    stale = []
    for name, text in render().items():
        path = os.path.join(OUT, name)
        try:
            with open(path, encoding="utf-8", newline="") as f:
                current = f.read()
        except FileNotFoundError:
            current = None
        if current == text:
            continue
        stale.append(name)
        if not args.check:
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
    if args.check and stale:
        print("out of date: %s; run python3 dev/make_examples.py" % ", ".join(stale))
        return 1
    print(("rewrote: %s" % ", ".join(stale)) if stale else "examples/service/ is up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main())
