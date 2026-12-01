"""Copy the files the Orca plugin shares with the Python server into the plugin folder.

    python3 dev/sync_plugin.py          # write orca-panel/shared/ and orca-panel/LICENSE
    python3 dev/sync_plugin.py --check  # exit 1, naming each file, when a copy differs

Orca installs only the plugin folder, orca-panel/, so the board page, d3, the SQL and the redaction
patterns are copied into orca-panel/shared/. The originals in orca_board/ stay the ones to edit;
run this after changing one, and commit both. tests/test_plugin_folder.py runs the check, so CI
fails when a copy is stale.
"""

import argparse
import glob
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLUGIN = os.path.join(ROOT, "orca-panel")
SHARED = os.path.join(PLUGIN, "shared")


def copies():
    """Map each copy's path in the plugin folder to its original, both relative to the repository."""
    out = {"orca-panel/LICENSE": "LICENSE"}
    # Every file of the board page, so a new asset beside index.html is copied too.
    static = os.path.join(ROOT, "orca_board", "static")
    for path in sorted(glob.glob(os.path.join(static, "**", "*"), recursive=True)):
        name = os.path.basename(path)
        if os.path.isfile(path) and not name.startswith("."):
            rel = os.path.relpath(path, static).replace(os.sep, "/")
            out["orca-panel/shared/static/" + rel] = "orca_board/static/" + rel
    out["orca-panel/shared/redact.json"] = "orca_board/redact.json"
    for path in sorted(glob.glob(os.path.join(ROOT, "orca_board", "sql", "*.sql"))):
        name = os.path.basename(path)
        out["orca-panel/shared/sql/" + name] = "orca_board/sql/" + name
    return out


def _read(rel):
    with open(os.path.join(ROOT, rel), "rb") as fh:
        return fh.read()


def _shared_files():
    """Files in orca-panel/shared/, relative to the repository; dotfiles (.DS_Store) are not ours."""
    for dirpath, _dirs, files in os.walk(SHARED):
        for name in files:
            if not name.startswith("."):
                yield os.path.relpath(os.path.join(dirpath, name), ROOT).replace(os.sep, "/")


def problems():
    """What --check reports: copies missing or different, and files in shared/ with no original."""
    found = []
    want = copies()
    for copy, original in want.items():
        if not os.path.exists(os.path.join(ROOT, copy)):
            found.append(copy + ": missing (copy of " + original + ")")
        elif _read(copy) != _read(original):
            found.append(copy + ": differs from " + original)
    for rel in _shared_files():
        if rel not in want:
            found.append(rel + ": no original in orca_board/")
    return sorted(found)


def sync():
    want = copies()
    for copy, original in want.items():
        dest = os.path.join(ROOT, copy)
        data = _read(original)
        if os.path.exists(dest) and _read(copy) == data:
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "wb") as fh:
            fh.write(data)
        print("copied " + original + " -> " + copy)
    for rel in list(_shared_files()):
        if rel not in want:
            os.remove(os.path.join(ROOT, rel))
            print("removed " + rel)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Copy the shared board files into the Orca plugin folder.")
    parser.add_argument("--check", action="store_true", help="only report stale copies")
    args = parser.parse_args(argv)
    if args.check:
        found = problems()
        for line in found:
            print(line)
        if found:
            print("run: python3 dev/sync_plugin.py", file=sys.stderr)
            return 1
        return 0
    sync()
    return 0


if __name__ == "__main__":
    sys.exit(main())
