"""The Orca plugin folder, orca-panel/: what Orca installs and the plugin directory sizes up.

Orca installs only that folder (the manifest is orca-panel/orca-plugin.json), so the files the plugin
shares with the Python server are copies in orca-panel/shared/, written by dev/sync_plugin.py. These
tests fail when a copy is stale, when the manifest names a file the folder lacks, or when the folder
grows past its budget (the directory holds large plugins for a maintainer's review).
"""

import json
import os
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLUGIN = os.path.join(ROOT, "orca-panel")
sys.path.insert(0, os.path.join(ROOT, "dev"))

# Room to grow, well under the 5.8 MB / 160 files the whole repository was as a plugin.
MAX_BYTES = 1_500_000
MAX_FILES = 80
# Folders Orca skips in a development folder and Git never holds; not part of an install.
SKIPPED = {".orca", ".git", "node_modules"}

needs_plugin = unittest.skipUnless(os.path.isfile(os.path.join(PLUGIN, "orca-plugin.json")),
                                   "orca-panel/ is in the repository, not in the sdist")


def tracked_files():
    """The plugin folder's files as Git has them (what a tag ships), else as they are on disk."""
    try:
        out = subprocess.run(["git", "ls-files", "-z", "--", "orca-panel"], cwd=ROOT, capture_output=True,
                             check=True, timeout=30).stdout
        names = [n for n in out.decode("utf-8").split("\0") if n]
        if names:
            return [os.path.join(ROOT, n) for n in names]
    except (OSError, subprocess.SubprocessError):
        pass
    found = []
    for dirpath, dirs, files in os.walk(PLUGIN):
        dirs[:] = [d for d in dirs if d not in SKIPPED]
        found.extend(os.path.join(dirpath, f) for f in files)
    return found


@needs_plugin
class PluginFolderTests(unittest.TestCase):

    def setUp(self):
        with open(os.path.join(PLUGIN, "orca-plugin.json"), encoding="utf-8") as fh:
            self.manifest = json.load(fh)

    def test_shared_copies_match_their_originals(self):
        import sync_plugin
        self.assertEqual(sync_plugin.problems(), [], "run: python3 dev/sync_plugin.py")

    def test_manifest_files_are_in_the_plugin_folder(self):
        m = self.manifest
        paths = [m["icon"], m["cover"]["path"], m["main"]] + [s["path"] for s in m["screenshots"]]
        paths += [p["entry"] for p in m["contributes"]["panels"]]
        paths += [e["entry"] for e in m["contributes"]["customEditors"]]
        for rel in paths:
            self.assertFalse(rel.startswith(("/", "..")), rel)
            self.assertTrue(os.path.isfile(os.path.join(PLUGIN, rel)), rel)

    def test_manifest_version_is_the_package_version(self):
        import orca_board
        self.assertEqual(self.manifest["version"], orca_board.__version__)

    def test_no_manifest_at_the_repository_root(self):
        # Orca and the plugin directory would take a root manifest for the whole repository again.
        self.assertFalse(os.path.exists(os.path.join(ROOT, "orca-plugin.json")))

    def test_folder_stays_small(self):
        files = tracked_files()
        total = sum(os.path.getsize(f) for f in files if os.path.isfile(f))
        self.assertLessEqual(len(files), MAX_FILES, "files in orca-panel/")
        self.assertLessEqual(total, MAX_BYTES, "bytes in orca-panel/")
        for f in files:
            rel = os.path.relpath(f, PLUGIN).replace(os.sep, "/")
            self.assertFalse(rel.endswith((".gif", ".ttf", ".otf", ".zip")), rel)
            self.assertNotIn("/test/", "/" + rel, "plain-Node tests live in tests/plugin/")


if __name__ == "__main__":
    unittest.main()
