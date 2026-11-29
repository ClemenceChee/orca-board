"""Where Orca keeps orchestration.db, per operating system.

Orca writes the database as ``<userData>/orchestration.db``. What ``userData`` is depends on how
Orca runs, so the board tries a short list of candidates and takes the first one that exists:

1. ``$ORCA_USER_DATA_PATH`` and ``$ORCA_USER_DATA``: Orca's own overrides of its data folder. Orca
   exports the first one into the terminals it opens, so a board started from an Orca terminal finds
   the right database even for a non-default profile.
2. The data folder of Orca's background service (orcad, used by ``orca serve`` and remote
   runtimes): ``$XDG_DATA_HOME/Orca`` when that is set, otherwise ``~/.orca``, on every OS.
3. The data folder of the Orca desktop app (Electron's ``userData``):
   macOS ``~/Library/Application Support/orca``, Windows ``%APPDATA%\\orca``, Linux
   ``$XDG_CONFIG_HOME/orca`` (default ``~/.config/orca``).

Sources, read in the Orca CLI and orcad bundles (orcad 0.1.0, minified JavaScript):

- ``orchestrationDbPath() { return join(app.getPath("userData"), "orchestration.db") }``
  (orcad-server.js, line 9866; the helper is on line 8913).
- orcad's ``userData``: ``ORCA_USER_DATA``, else ``XDG_DATA_HOME/Orca``, else ``~/.orca``
  (orcad-server.js, line 400).
- The desktop data folder per platform: darwin ``~/Library/Application Support/orca``, win32
  ``%APPDATA%/orca``, otherwise ``(XDG_CONFIG_HOME || ~/.config)/orca``, with
  ``ORCA_USER_DATA_PATH`` taking precedence (out/cli/index.js, line 101; the same logic again on
  line 1433, where a missing APPDATA falls back to ``~/AppData/Roaming``).

Confidence: ``~/.orca`` is confirmed on Linux against a running Orca, and ``%APPDATA%\\orca`` for the
Windows desktop app on a real install. The macOS desktop folder comes from Orca's source only and has
not been checked against a real install; if the board does not find the database there, pass
``--db`` (or set ``ORCA_BOARD_DB``).

Everything here is a pure function of (platform, environment, home) so tests can check every OS on
any OS. No file is created or written.
"""

import ntpath
import os
import posixpath
import sys

DB_NAME = "orchestration.db"


def _pathmod(platform):
    return ntpath if platform == "win32" else posixpath


def candidates(platform=None, env=None, home=None):
    """Every place Orca may keep orchestration.db on `platform`, most specific first, no duplicates."""
    platform = sys.platform if platform is None else platform
    env = os.environ if env is None else env
    home = os.path.expanduser("~") if home is None else home
    p = _pathmod(platform)
    dirs = []
    for var in ("ORCA_USER_DATA_PATH", "ORCA_USER_DATA"):
        if env.get(var):
            dirs.append(env[var])
    # orcad, the background service: the same layout on every OS.
    if env.get("XDG_DATA_HOME"):
        dirs.append(p.join(env["XDG_DATA_HOME"], "Orca"))
    dirs.append(p.join(home, ".orca"))
    # The desktop app's Electron userData folder.
    if platform == "darwin":
        dirs.append(p.join(home, "Library", "Application Support", "orca"))
    elif platform == "win32":
        dirs.append(p.join(env.get("APPDATA") or p.join(home, "AppData", "Roaming"), "orca"))
    else:
        dirs.append(p.join(env.get("XDG_CONFIG_HOME") or p.join(home, ".config"), "orca"))
    out = []
    for d in dirs:
        path = p.join(d, DB_NAME)
        if path not in out:
            out.append(path)
    return out


def default_db(platform=None, env=None, home=None, exists=os.path.exists):
    """The first candidate that exists, else the first candidate (so errors name a real guess)."""
    found = candidates(platform, env, home)
    for path in found:
        if exists(path):
            return path
    return found[0]
