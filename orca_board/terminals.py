"""Which coordinator terminals are still open: the `coordinator_open` field of a run summary.

Orca's database does not record that a coordinator's terminal was closed, so the server asks Orca's own
CLI for the live terminals (`orca terminal list --json`, read-only) and compares each run's `term_*`
coordinator handles with that list:

    True   a `term_*` coordinator handle of the run is live
    False  the run has `term_*` handles and none of them is live
    None   unknown: no CLI, the probe failed, or the run has no `term_*` handle

Which CLI (resolve_cli): $ORCA_BOARD_ORCA_CLI when set (an empty value turns the probe off), else
~/.orca/cli/bin/orca when it is executable, else `orca-ide` on PATH, else, on macOS and Windows only,
`orca` on PATH. A bare `orca` is never run on Linux: there it can be the GNOME screen reader.

The handle set is cached for CACHE_SECONDS, so the SSE poller can ask every second and the CLI still runs
at most twice a minute. Any failure gives None and one stderr line, never an error. Standard library only.
"""

import json
import os
import shutil
import subprocess
import sys
import threading
import time

ENV = "ORCA_BOARD_ORCA_CLI"
TIMEOUT = 3.0
CACHE_SECONDS = 30.0
ARGS = ("terminal", "list", "--json")


def resolve_cli(env=None, platform=None, home=None, which=shutil.which):
    """The Orca CLI to run, or None when there is none (or $ORCA_BOARD_ORCA_CLI is empty)."""
    env = os.environ if env is None else env
    platform = sys.platform if platform is None else platform
    if ENV in env:
        return os.path.expanduser(env[ENV]) or None
    home = os.path.expanduser("~") if home is None else home
    bundled = os.path.join(home, ".orca", "cli", "bin", "orca")
    if os.path.isfile(bundled) and os.access(bundled, os.X_OK):
        return bundled
    found = which("orca-ide")
    if found:
        return found
    if platform == "darwin" or platform == "win32":
        return which("orca")
    return None  # Linux and the rest: `orca` may be the screen reader


def parse(text):
    """`terminal list --json` output -> the set of terminal handles. Raises ValueError when it is not
    an `{"ok": true, "result": {"terminals": [...]}}` answer."""
    doc = json.loads(text)
    if not isinstance(doc, dict) or doc.get("ok") is not True:
        raise ValueError("not ok")
    terms = (doc.get("result") or {}).get("terminals")
    if not isinstance(terms, list):
        raise ValueError("no terminal list")
    return frozenset(t["handle"] for t in terms if isinstance(t, dict) and isinstance(t.get("handle"), str))


def coordinator_open(run, live):
    """True, False or None for one run summary, given the live handle set (None: unknown)."""
    if live is None:
        return None
    handles = [h for h in (run.get("coordinator_handles") or []) + [run.get("coordinator_handle")]
               if isinstance(h, str) and h.startswith("term_")]
    if not handles:
        return None
    return any(h in live for h in handles)


class Probe:
    """The live terminal handles, from the Orca CLI, cached. Thread-safe: while one caller refreshes,
    the others get the previous answer instead of waiting."""

    def __init__(self, cli=None, run=subprocess.run, clock=time.monotonic, ttl=CACHE_SECONDS):
        self._cli = cli
        self._resolved = cli is not None
        self._run = run
        self._clock = clock
        self._ttl = ttl
        self._lock = threading.Lock()
        self._handles = None
        self._at = None
        self._logged = False

    def handles(self):
        """A frozenset of live handles, or None when unknown."""
        now = self._clock()
        if self._at is not None and now - self._at < self._ttl:
            return self._handles
        if not self._lock.acquire(blocking=False):
            return self._handles
        try:
            self._handles = self._probe()
            self._at = self._clock()
            return self._handles
        finally:
            self._lock.release()

    def _probe(self):
        if not self._resolved:
            self._cli, self._resolved = resolve_cli(), True
        if not self._cli:
            return None
        try:
            done = self._run([self._cli] + list(ARGS), stdin=subprocess.DEVNULL, capture_output=True,
                             timeout=TIMEOUT, check=False,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if done.returncode != 0:
                raise ValueError("exit status %s" % done.returncode)
            return parse(done.stdout)
        except (OSError, ValueError, subprocess.SubprocessError, AttributeError, TypeError) as exc:
            self._note(exc)
            return None

    def _note(self, exc):
        """One stderr line, the first time the probe fails."""
        if self._logged:
            return
        self._logged = True
        try:
            sys.stderr.write("orca-board: cannot list Orca's terminals with %s (%s); coordinator_open is "
                             "unknown\n" % (self._cli, type(exc).__name__))
        except (OSError, ValueError, AttributeError):
            pass
