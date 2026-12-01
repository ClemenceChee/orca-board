"""coordinator_open: which Orca CLI is run, how its terminal list is read, the cache, and the field in the
run summaries the server sends (orca_board/terminals.py). The CLI is never run here: subprocess is faked."""

import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from orca_board import board_sql, server, terminals  # noqa: E402
from tests import fixture_db as F  # noqa: E402


def answer(handles, ok=True):
    return json.dumps({"ok": ok, "result": {"terminals": [{"handle": h, "title": "x"} for h in handles]}}).encode()


class FakeRun:
    """Stands in for subprocess.run: records each call and gives a fixed answer (or raises)."""

    def __init__(self, stdout=b"", returncode=0, exc=None):
        self.stdout, self.returncode, self.exc = stdout, returncode, exc
        self.calls = []

    def __call__(self, args, **kw):
        self.calls.append((args, kw))
        if self.exc is not None:
            raise self.exc
        return subprocess.CompletedProcess(args, self.returncode, self.stdout, b"")


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class ResolveTests(unittest.TestCase):

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="orca-board-terminals-")
        self.addCleanup(shutil.rmtree, self.home, True)
        self.bundled = os.path.join(self.home, ".orca", "cli", "bin", "orca")

    def bundle(self, mode=0o700):
        os.makedirs(os.path.dirname(self.bundled))
        with open(self.bundled, "w") as fh:
            fh.write("#!/bin/sh\n")
        os.chmod(self.bundled, mode)

    def resolve(self, env=None, platform="linux", path=()):
        return terminals.resolve_cli(env=env or {}, platform=platform, home=self.home,
                                     which=lambda name: "/usr/bin/" + name if name in path else None)

    def test_env_wins_and_empty_turns_the_probe_off(self):
        self.bundle()
        self.assertEqual(self.resolve({terminals.ENV: "/opt/orca"}, path=("orca-ide",)), "/opt/orca")
        self.assertIsNone(self.resolve({terminals.ENV: ""}, path=("orca-ide", "orca")))

    @unittest.skipIf(sys.platform == "win32", "executable bits are POSIX")
    def test_bundled_cli_then_orca_ide(self):
        self.bundle()
        self.assertEqual(self.resolve(path=("orca-ide",)), self.bundled)
        os.chmod(self.bundled, 0o600)
        self.assertEqual(self.resolve(path=("orca-ide",)), "/usr/bin/orca-ide", "not executable: skipped")

    def test_never_a_bare_orca_on_linux(self):
        self.assertIsNone(self.resolve(platform="linux", path=("orca",)))
        self.assertIsNone(self.resolve(platform="freebsd13", path=("orca",)))
        self.assertEqual(self.resolve(platform="linux", path=("orca", "orca-ide")), "/usr/bin/orca-ide")

    def test_bare_orca_on_macos_and_windows(self):
        self.assertEqual(self.resolve(platform="darwin", path=("orca",)), "/usr/bin/orca")
        self.assertEqual(self.resolve(platform="win32", path=("orca",)), "/usr/bin/orca")
        self.assertEqual(self.resolve(platform="darwin", path=("orca", "orca-ide")), "/usr/bin/orca-ide")
        self.assertIsNone(self.resolve(platform="darwin"))


class ProbeTests(unittest.TestCase):

    def probe(self, fake, cli="/opt/orca", clock=None):
        return terminals.Probe(cli=cli, run=fake, clock=clock or Clock())

    def quiet(self):
        return contextlib.redirect_stderr(io.StringIO())

    def test_parses_the_handles_and_runs_an_argument_list_without_shell_or_stdin(self):
        fake = FakeRun(answer(["term_a", "term_b"]))
        self.assertEqual(self.probe(fake).handles(), frozenset({"term_a", "term_b"}))
        args, kw = fake.calls[0]
        self.assertEqual(args, ["/opt/orca", "terminal", "list", "--json"])
        self.assertNotIn("shell", kw)
        self.assertIs(kw["stdin"], subprocess.DEVNULL)
        self.assertEqual(kw["timeout"], terminals.TIMEOUT)

    def test_parse_refuses_what_is_not_an_ok_terminal_list(self):
        self.assertEqual(terminals.parse(answer([])), frozenset())
        for bad in (answer(["term_a"], ok=False), b"not json", b"[]", b'{"ok": true}',
                    b'{"ok": true, "result": {"terminals": {}}}', b'{"ok": true, "result": []}'):
            with self.assertRaises(ValueError, msg=bad):
                terminals.parse(bad)
        self.assertEqual(terminals.parse(b'{"ok":true,"result":{"terminals":[{"handle":"term_a"},{"x":1},"y"]}}'),
                         frozenset({"term_a"}))

    def test_every_failure_is_unknown_with_one_log_line(self):
        cases = [FakeRun(exc=subprocess.TimeoutExpired(["orca"], 3)), FakeRun(exc=FileNotFoundError()),
                 FakeRun(exc=PermissionError()), FakeRun(answer(["term_a"]), returncode=1), FakeRun(b"{"),
                 FakeRun(answer(["term_a"], ok=False))]
        for fake in cases:
            err = io.StringIO()
            clock = Clock()
            p = self.probe(fake, clock=clock)
            with contextlib.redirect_stderr(err):
                self.assertIsNone(p.handles())
                clock.t += terminals.CACHE_SECONDS + 1
                self.assertIsNone(p.handles())
            self.assertEqual(len(fake.calls), 2)
            self.assertEqual(err.getvalue().count("\n"), 1, err.getvalue())

    def test_no_cli_is_unknown_and_runs_nothing(self):
        fake = FakeRun(answer(["term_a"]))
        self.assertIsNone(self.probe(fake, cli="").handles())
        self.assertEqual(fake.calls, [])

    def test_the_answer_is_cached(self):
        fake = FakeRun(answer(["term_a"]))
        clock = Clock()
        p = self.probe(fake, clock=clock)
        for _ in range(5):
            self.assertEqual(p.handles(), frozenset({"term_a"}))
        clock.t += terminals.CACHE_SECONDS - 1
        p.handles()
        self.assertEqual(len(fake.calls), 1)
        fake.stdout = answer([])
        clock.t += 2
        self.assertEqual(p.handles(), frozenset())
        self.assertEqual(len(fake.calls), 2)
        with self.quiet():
            fake.exc = OSError()
            clock.t += terminals.CACHE_SECONDS + 1
            self.assertIsNone(p.handles(), "a failure replaces the old answer: unknown, not stale")

    def test_coordinator_open(self):
        run = {"coordinator_handle": "term_a", "coordinator_handles": ["term_a", "orca_session_id:s1", "term_b"]}
        self.assertIs(terminals.coordinator_open(run, frozenset({"term_b"})), True)
        self.assertIs(terminals.coordinator_open(run, frozenset({"term_c"})), False)
        self.assertIsNone(terminals.coordinator_open(run, None))
        self.assertIsNone(terminals.coordinator_open({"coordinator_handles": ["orca_session_id:s1"]}, frozenset()))
        self.assertIs(terminals.coordinator_open({"coordinator_handle": "term_a", "coordinator_handles": []},
                                                 frozenset({"term_a"})), True)


class SummaryTests(unittest.TestCase):
    """coordinator_open in snapshot runs and run, history's run, and the SSE run events."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="orca-board-terminals-")
        cls.db = F.build(os.path.join(cls.tmp, "orchestration.db"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, True)

    def setUp(self):
        self.conn = board_sql.connect(self.db)
        self.addCleanup(self.conn.close)
        self.clock = Clock()

    def probe(self, handles):
        self.fake = FakeRun(answer(handles))
        return terminals.Probe(cli="/opt/orca", run=self.fake, clock=self.clock)

    def opened(self, runs):
        return {r["id"]: r["coordinator_open"] for r in runs}

    def test_snapshot_and_history(self):
        p = self.probe([F.TERM_COORD_A2, "term_unrelated"])
        snap = server.snapshot(self.conn, F.RUN_ACTIVE, 0, probe=p)
        self.assertEqual(self.opened(snap["runs"]),
                         {F.RUN_ACTIVE: True, F.RUN_DONE: False, F.RUN_EMPTY: False, F.RUN_CHILD: False})
        self.assertIs(snap["run"]["coordinator_open"], True)
        self.assertIs(server.history(self.conn, F.RUN_DONE, probe=p)["run"]["coordinator_open"], False)
        self.assertEqual(len(self.fake.calls), 1, "one probe for every run, then the cache")

    def test_no_probe_or_a_failed_probe_is_null(self):
        snap = server.snapshot(self.conn, "active", 0)
        self.assertEqual(set(self.opened(snap["runs"]).values()), {None})
        failing = terminals.Probe(cli="/opt/orca", run=FakeRun(exc=subprocess.TimeoutExpired("x", 3)), clock=self.clock)
        with contextlib.redirect_stderr(io.StringIO()):
            snap = server.snapshot(self.conn, "active", 0, probe=failing)
        self.assertEqual(set(self.opened(snap["runs"]).values()), {None})
        self.assertIsNone(snap["run"]["coordinator_open"])

    def test_a_coordinator_that_closes_sends_a_run_event(self):
        p = self.probe([F.TERM_COORD_A, F.TERM_COORD_F])
        feed = server.ChangeFeed(self.conn, None, probe=p)
        self.assertEqual(feed.poll(), [])
        self.fake.stdout = answer([F.TERM_COORD_A])
        self.assertEqual(feed.poll(), [], "cached: the change is not seen yet")
        self.clock.t += terminals.CACHE_SECONDS + 1
        events = feed.poll()
        self.assertEqual(sorted((name, r["id"], r["coordinator_open"]) for name, r in events),
                         sorted([("run", F.RUN_DONE, False), ("run", F.RUN_EMPTY, False)]))
        self.assertEqual(feed.poll(), [])
        self.assertEqual(len(self.fake.calls), 2)


if __name__ == "__main__":
    unittest.main()
