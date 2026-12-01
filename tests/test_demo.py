"""`orca-board --demo`: the synthetic run (orca_board/demo.py) served by the real board server.

The demo never opens a database. These tests check that what it produces has the shapes of
docs/reference/api.md (the same key sets the database tests use), that it moves, that --demo refuses
--db and --source, that only demo mode carries the "demo data" marker, and that a real
`python -m orca_board --demo` process answers the API and streams changes.
"""

import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from orca_board import demo, server, sources  # noqa: E402
from tests import fixture_db as F  # noqa: E402
from tests.support import server_env, wait_until_serving  # noqa: E402
from tests.test_board import (DISPATCH_KEYS, GATE_KEYS, HISTORY_KINDS, MESSAGE_KEYS, RUN_KEYS,  # noqa: E402
                              STATS_KEYS, TASK_KEYS, TEXT, check_shape)

SMOKE_PORT = 8521  # the port the plan names; another free one if it is taken. Never 8510 (a live board).
SSE_WAIT = float(os.environ.get("ORCA_BOARD_TEST_SSE_WAIT") or 10)
EVENT_KEYS = {"task": TASK_KEYS, "dispatch": DISPATCH_KEYS, "gate": GATE_KEYS, "message": MESSAGE_KEYS,
              "run": RUN_KEYS, "stats": STATS_KEYS}


def _free_port(preferred=None):
    if preferred:
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", preferred))
                return preferred
            except OSError:
                pass
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _cli(args, env=None):
    full_env = dict(os.environ, PYTHONPATH=ROOT)
    for name in ("ORCA_BOARD_DB", "ORCA_BOARD_SOURCES", server.DEMO_ENV):
        full_env.pop(name, None)
    full_env.update(env or {})
    return subprocess.run([sys.executable, "-m", "orca_board"] + list(args), cwd=tempfile.gettempdir(),
                          env=full_env, capture_output=True, timeout=30, **TEXT)


class GeneratorTests(unittest.TestCase):
    """The DemoRun object on its own, stepped by hand (no threads, no sleeping)."""

    def test_snapshot_has_the_api_shape(self):
        run = demo.DemoRun()
        snap = run.snapshot()
        check_shape(self, snap)
        self.assertEqual(snap["run"]["id"], run.r1, "the live run is the active one")
        self.assertEqual(len(snap["runs"]), 3)
        # The theme pass was started from inside the T3 frontend worker of the live run.
        sub = next(r for r in snap["runs"] if r["id"] == run.r3)
        self.assertEqual(sub["started_by"], {"run_id": run.r1, "dispatch_id": "ctx_f3e4d2", "task_id": "task_f3e404"})
        self.assertEqual([r["started_by"] for r in snap["runs"] if r["id"] != run.r3], [None, None])
        self.assertTrue(snap["run"]["objective"].startswith("Demo: "))
        check_shape(self, run.snapshot(run.r2))
        self.assertEqual(run.snapshot(n_messages=3)["messages"], snap["messages"][-3:])
        with self.assertRaises(demo.UnknownRun):
            run.snapshot("run_nope")

    def test_history_and_profiles(self):
        run = demo.DemoRun()
        h = run.history()
        self.assertEqual(set(h["run"]), RUN_KEYS)
        self.assertTrue({e["kind"] for e in h["events"]} <= HISTORY_KINDS)
        self.assertEqual([e["t"] for e in h["events"]], sorted(e["t"] for e in h["events"]))
        p = run.profiles(window=7)
        with open(os.path.join(ROOT, "tests", "golden", "profiles.json"), encoding="utf-8") as fh:
            golden = json.load(fh)["answers"]
        golden = (golden[0] if isinstance(golden, list) else next(iter(golden.values())))
        golden = golden.get("body", golden)
        self.assertEqual(set(p), set(golden), "the same keys as the database answer")
        self.assertEqual(p["window"]["runs"], 7)
        self.assertIn("opencode", {a["agent"] for a in p["agents"]})

    def test_the_stream_moves_and_has_the_api_shape(self):
        """Three minutes of simulation: every event is one the server streams, with the API's keys, and
        every effect the demo promises happens (dispatch and finish, failure and retry, gate open and
        resolve, messages)."""
        run = demo.DemoRun(cycle=0)
        feed = run.feed("active")
        self.assertEqual(set(feed.cursor()), {"message_seq", "task_ts", "dispatch_ts", "gate_ts"})
        seen = []
        for _ in range(180):
            run.step()
            seen += feed.poll()
        names = {n for n, _ in seen}
        self.assertTrue(names <= set(sources.SSE_EVENTS), names)
        for name, data in seen:
            self.assertEqual(set(data), EVENT_KEYS[name], name)
        tasks = [d for n, d in seen if n == "task"]
        disp = [d for n, d in seen if n == "dispatch"]
        gates = [d for n, d in seen if n == "gate"]
        msgs = [d for n, d in seen if n == "message"]
        self.assertTrue({"completed", "failed", "dispatched"} <= {t["status"] for t in tasks})
        self.assertTrue(any(d["retry_of_dispatch_id"] for d in disp), "a retry")
        self.assertTrue(any(d["state"] == "stopped" for d in disp), "a failure")
        self.assertTrue({"pending", "resolved"} <= {g["status"] for g in gates})
        self.assertTrue({"heartbeat", "dispatch", "worker_done", "escalation", "decision_gate"}
                        <= {m["type"] for m in msgs})
        seqs = [m["sequence"] for m in msgs]
        self.assertEqual(seqs, sorted(set(seqs)), "each message once, in order")
        check_shape(self, run.snapshot())

    def test_events_are_copies(self):
        """An event keeps the state it was sent with, even after the simulation moves the object on."""
        run = demo.DemoRun(cycle=0)
        feed = run.feed("active")
        for _ in range(4):
            run.step()
        started = [d for n, d in feed.poll() if n == "dispatch" and d["id"] == "ctx_9b0bd1"]
        for _ in range(8):
            run.step()
        self.assertEqual(started[0]["state"], "starting")
        self.assertEqual(run.dispatches["ctx_9b0bd1"]["state"], "stopped")

    def test_restart_sends_hello_and_reseeds(self):
        run = demo.DemoRun(cycle=15)
        feed = run.feed("active")
        all_feed = run.feed("all")
        for _ in range(15):
            run.step()
        self.assertIn("ctx_7e57d1", run.dispatches)
        before = run.seq
        run.step()  # tick 16: starts over
        self.assertNotIn("ctx_7e57d1", run.dispatches, "the seeded state is back")
        self.assertGreater(run.seq, before, "message sequence keeps rising across a restart")
        polled = feed.poll()
        self.assertEqual([n for n, _ in polled][-1:], ["hello"])
        self.assertEqual([n for n, _ in all_feed.poll()][-1:], ["hello"])
        run.step()
        run.step()
        run.step()
        self.assertTrue(any(n == "message" for n, _ in feed.poll()), "and moves again")

    def test_since_replays_messages(self):
        run = demo.DemoRun()
        last = run.snapshot()["messages"][-1]["sequence"]
        feed = run.feed("active", since=last - 2)
        got = [d["sequence"] for n, d in feed.poll() if n == "message"]
        self.assertEqual(got, [last - 1, last])

    def test_ids_are_stable_and_neutral(self):
        self.assertEqual(demo.run_ids("Mock", False)[:2], (demo.FIXED_R1, demo.FIXED_R2))
        self.assertEqual(demo.term_for("ctx_x"), demo.term_for("ctx_x"))
        text = json.dumps([demo.DemoRun().snapshot(), demo.DemoRun().profiles()]).lower()
        self.assertNotIn("hermes", text)


class MarkerTests(unittest.TestCase):
    """The "demo data" badge: /api/health says demo only in demo mode, and the page shows it from there."""

    def test_health_marks_demo_only(self):
        self.assertIs(demo.DemoRun().health()["demo"], True)
        self.assertNotIn("demo", demo.DemoRun(marker=False).health(), "the dev mock (screenshots) has no marker")
        with tempfile.TemporaryDirectory() as tmp:
            db = os.path.join(tmp, "o.db")
            F.build(db)
            self.assertNotIn("demo", server.health(db), "a real database: no marker")

    def test_page_badge_follows_health(self):
        with open(os.path.join(ROOT, "orca_board", "static", "index.html"), encoding="utf-8") as fh:
            html = fh.read()
        self.assertIn('<span id="demo" class="badge-h demo" hidden', html, "hidden until health says demo")
        self.assertIn("$('#demo').hidden = !(j && j.demo === true);", html)


class CLITests(unittest.TestCase):

    def test_demo_refuses_db_and_source(self):
        for extra in (["--db", "x.db"], ["--source", "Remote=http://127.0.0.1:8522"], ["--print-systemd-unit"]):
            r = _cli(["--demo"] + extra)
            self.assertEqual(r.returncode, 2, r.stderr)
            self.assertIn("--demo serves synthetic data only", r.stderr)
            self.assertIn(extra[0], r.stderr)
        r = _cli(["--db", "x.db", "--once"], env={server.DEMO_ENV: "1"})
        self.assertEqual(r.returncode, 2, "ORCA_BOARD_DEMO=1 refuses --db too: " + r.stderr)

    def test_demo_once_reads_no_database(self):
        r = _cli(["--demo", "--once"], env={"ORCA_BOARD_DB": os.path.join(tempfile.gettempdir(), "none.db")})
        self.assertEqual(r.returncode, 0, r.stderr)
        snap = json.loads(r.stdout)
        check_shape(self, snap)
        self.assertTrue(snap["run"]["objective"].startswith("Demo: "))
        r = _cli(["--once"], env={server.DEMO_ENV: "1"})
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_demo_port_in_use(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            s.listen(1)
            r = _cli(["--demo", "--port", str(s.getsockname()[1])])
        self.assertEqual(r.returncode, 2)
        self.assertIn("already in use", r.stderr)


class SmokeTests(unittest.TestCase):
    """A real `python -m orca_board --demo --port 8521` process: the API answers and the stream moves."""

    @classmethod
    def setUpClass(cls):
        cls.port = _free_port(SMOKE_PORT)
        assert cls.port != 8510
        env = server_env(ROOT)
        for name in ("ORCA_BOARD_DB", "ORCA_BOARD_SOURCES", server.DEMO_ENV):
            env.pop(name, None)
        cls.proc = subprocess.Popen([sys.executable, "-m", "orca_board", "--demo", "--port", str(cls.port)],
                                    cwd=tempfile.gettempdir(), env=env,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, **TEXT)
        wait_until_serving(cls.proc, cls.port)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
            cls.proc.communicate()

    def get(self, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("GET", path, headers=headers or {})
            resp = conn.getresponse()
            return resp.status, dict(resp.getheaders()), resp.read()
        finally:
            conn.close()

    def test_health_snapshot_and_security_headers(self):
        status, _, body = self.get("/api/health")
        self.assertEqual(status, 200)
        self.assertIs(json.loads(body)["demo"], True)
        status, headers, body = self.get("/api/snapshot")
        self.assertEqual(status, 200)
        check_shape(self, json.loads(body))
        self.assertEqual(headers.get("X-Frame-Options"), "DENY")
        status, headers, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn("script-src 'self' 'sha256-", headers.get("Content-Security-Policy", ""))
        self.assertIn(b'id="demo"', body)
        status, _, _ = self.get("/api/health", {"Host": "rebind.example"})
        self.assertEqual(status, 421, "the Host check applies in demo mode too")
        status, _, body = self.get("/api/sources")
        self.assertEqual(json.loads(body)["sources"][0]["status"], "live")

    def test_stream_shows_changes(self):
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=SSE_WAIT + 5)
        try:
            sock.sendall(b"GET /api/events?run=active HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n\r\n" % self.port)
            fp = sock.makefile("rb")
            self.assertIn(b"200", fp.readline())
            names, name = [], None
            deadline = time.monotonic() + SSE_WAIT + 2
            while time.monotonic() < deadline and not ({"task", "dispatch"} & set(names) and "message" in names):
                line = fp.readline()
                if not line:
                    break
                if line.startswith(b"event: "):
                    name = line[7:].strip().decode()
                elif line.startswith(b"data: ") and name:
                    data = json.loads(line[6:])
                    if name in EVENT_KEYS:
                        self.assertEqual(set(data), EVENT_KEYS[name], name)
                    names.append(name)
            self.assertEqual(names[:1], ["hello"])
            self.assertIn("message", names)
            self.assertTrue({"task", "dispatch"} & set(names), names)
        finally:
            sock.close()


if __name__ == "__main__":
    unittest.main()
