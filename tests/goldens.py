"""Golden API answers: what the board server returns for the synthetic fixture (tests/fixture_db.py).

`collect()` starts a BoardServer on a free loopback port over a fresh fixture copy and records the answer
to each request in CASES, plus one short /api/events sequence (the stream opens, a few rows are written
in one transaction, the events that follow are recorded). The answers are normalised so they do not
depend on the clock or the temp folder (see `normalise`), then written to tests/golden/<endpoint>.json.
tests/golden/redact.json holds redaction inputs and outputs (REDACT_INPUTS).

These files are the contract a second reader of the same database has to meet (the plugin's Node reader,
orca-panel/src/local/, checked by orca-panel/test/local.test.ts): same request, same JSON. tests/test_golden.py checks that the Python server
still gives exactly these answers. After a deliberate change to an answer, regenerate them with

    python3 dev/make_goldens.py

and review the diff of tests/golden/ like any other change.
"""

import http.client
import json
import os
import shutil
import socket
import sqlite3
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from orca_board import redact, server  # noqa: E402
from tests import fixture_db as F  # noqa: E402

GOLDEN_DIR = os.path.join(ROOT, "tests", "golden")

# Values that depend on when the request ran, or where the database lives, and what they become.
NOW = "<now>"
DB = "<db>"

# endpoint -> [request path]. Each answer is recorded with its HTTP status.
CASES = {
    "snapshot": [
        "/api/snapshot",
        "/api/snapshot?run=%s" % F.RUN_DONE,
        "/api/snapshot?run=%s" % F.RUN_EMPTY,
        "/api/snapshot?run=%s&messages=3" % F.RUN_ACTIVE,
        "/api/snapshot?messages=0",
        "/api/snapshot?run=run_unknown",
        "/api/snapshot?messages=x",
    ],
    "history": [
        "/api/history",
        "/api/history?run=%s" % F.RUN_DONE,
        "/api/history?run=%s" % F.RUN_EMPTY,
        "/api/history?run=run_unknown",
    ],
    "health": [
        "/api/health",
    ],
    "profiles": [
        "/api/profiles",
        "/api/profiles?run=%s" % F.RUN_DONE,
        "/api/profiles?run=%s&window=1" % F.RUN_ACTIVE,
        "/api/profiles?run=run_unknown",
    ],
}

EVENTS_REQUEST = "/api/events?run=%s" % F.RUN_ACTIVE
EVENT_WAIT = float(os.environ.get("ORCA_BOARD_TEST_SSE_WAIT") or 10)


def _fake(*parts):
    """Join pieces into a synthetic secret-shaped string; keeps scanners quiet about this file."""
    return "".join(parts)


# A synthetic secret-shaped string, kept in pieces (here and in the golden file) so secret scanners
# leave both alone; the message below carries it as {FAKE_TOKEN}.
FAKE_TOKEN_PARTS = ["gh", "p_", "A1b2C3d4E5f6G7h8I9j0", "K1l2M3n4O5p6Q7r8"]
FAKE_TOKEN = "{FAKE_TOKEN}"


# Written in one transaction after the stream's `hello`, so the server's next poll sees all of it.
EVENT_WRITES = [
    ("INSERT INTO messages (id, run_id, sequence, type, priority, from_handle, to_handle, thread_id, subject,"
     " body, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
     ("msg_%012d" % (F.MAX_SEQUENCE + 1), F.RUN_ACTIVE, F.MAX_SEQUENCE + 1, "worker_done", "normal",
      "dispatch:" + F.D3, "run:" + F.RUN_ACTIVE, None, "UI done",
      "Done. Pushed with GH_TOKEN=" + FAKE_TOKEN,
      "2026-01-05 10:00:00")),
    ("INSERT INTO message_dispatch_provenance VALUES (?, ?, ?)",
     ("msg_%012d" % (F.MAX_SEQUENCE + 1), F.D3, F.T_UI)),
    ("UPDATE tasks SET status = 'completed', result = 'UI live.', completed_at = ? WHERE id = ?",
     ("2026-01-05 10:00:01", F.T_UI)),
    ("UPDATE dispatch_contexts SET status = 'completed', completed_at = ? WHERE id = ?",
     ("2026-01-05T10:00:01.000Z", F.D3)),
    ("UPDATE worker_dispatches SET state = 'succeeded', stage = 'settled', updated_at = ? WHERE dispatch_id = ?",
     ("2026-01-05 10:00:02", F.D3)),
    ("UPDATE decision_gates SET status = 'resolved', resolution = 'Tokens', resolved_at = ? WHERE id = ?",
     ("2026-01-05 10:00:03", F.G_PENDING)),
]


# Redaction: inputs and what redact() makes of them. The inputs are stored in pieces of at most
# PIECE characters (joined before use), so no secret-shaped string sits whole in the golden file.
PIECE = 4
_ALNUM36 = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"
REDACT_INPUTS = [
    "before " + _fake("gh", "p_", _ALNUM36) + " after",
    "before " + _fake("gh", "s_", _ALNUM36) + " after",
    "before " + _fake("github", "_pat_", "11ABCDEFG0123456789_abcdefghij") + " after",
    "before " + _fake("sk-", "ant-", "api03-", _ALNUM36) + " after",
    "before " + _fake("sk-", "proj-", _ALNUM36) + " after",
    "before " + _fake("AK", "IA", "ABCDEFGHIJ234567") + " after",
    "before " + _fake("xo", "xb-", "1234567890-abcdefghij") + " after",
    "before " + _fake("AI", "za", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q") + " after",
    "before " + _fake("ey", "JhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".",
                      "dozjgNryP4J3jVmNHl0w5N") + " after",
    "key:\n" + _fake("-----BEGIN ", "RSA PRIVATE", " KEY-----") + "\nMIIEowIBAAKCAQEA\nabc\n"
    + _fake("-----END ", "RSA PRIVATE", " KEY-----") + "\ndone",
    "head " + _fake("-----BEGIN ", "OPENSSH PRIVATE", " KEY-----") + "\nMIIEowIBAAKCAQEA\nabc",
    "Authorization: Bearer " + _fake("abc.DEF_", "ghi-1234567890"),
    "Bearer " + _fake("gh", "p_", _ALNUM36),
    "git clone https://" + _fake("bob", ":", "s3cretpw") + "@git.example/r.git",
    "postgres://" + _fake("app", ":", "pw") + "@db.example:5432/x",
    "aws_secret_access_key = " + _fake("wJalrXUtnFEMI/K7MDENG/", "bPxRfiCYEXAMPLEKEY"),
    "AWS_SECRET_ACCESS_KEY=" + _fake("wJalrXUtnFEMI/K7MDENG/", "bPxRfiCYEXAMPLEKEY"),
    "GITHUB_TOKEN=" + _fake("abcd", "efgh1234"),
    "GH_TOKEN=" + _fake("gh", "p_", _ALNUM36),
    "export DB_PASSWORD='" + _fake("hunter2", "hunter2") + "'",
    "client_secret: " + _fake("zzzz", "9999yy"),
    '{"api_key": "' + _fake("k-", "1234567890") + '"}',
    "?access_token=" + _fake("abc", "defghij") + "&x=1",
    "max_tokens=200", "tokens: 120000", "token_budget=12345678", "SECRET=short", "Bearer of bad news",
    "AKIA is a prefix", "ghp_short", "sk-learn", "ssh git@github.com:org/repo.git", "user@example.com",
    "https://github.com/ClemenceChee/orca-board", "commit 7749390 and ctx_a00000000001", "",
]


def _pieces(text):
    return [text[i:i + PIECE] for i in range(0, len(text), PIECE)]


def redact_cases():
    return {"about": "Inputs (join the pieces) and the output of orca_board.redact.redact() for each.",
            "cases": [{"pieces": _pieces(t), "want": redact.redact(t)} for t in REDACT_INPUTS]}


# ------------------------------------------------------------------------------------------- normalise

def normalise(endpoint, body):
    """`body` with its clock- and path-dependent values replaced (a copy; the input is not changed)."""
    body = json.loads(json.dumps(body))
    if not isinstance(body, dict):
        return body
    if endpoint in ("snapshot", "profiles") and "generated_at" in body:
        body["generated_at"] = NOW
    if endpoint == "snapshot" and body.get("stats"):
        body["stats"]["time"]["idle_s"] = NOW
    if endpoint == "health" and "db" in body:
        body["db"] = DB
    return body


def normalise_event(name, data):
    data = json.loads(json.dumps(data))
    if name == "stats" and isinstance(data, dict):
        data["time"]["idle_s"] = NOW
    return data


# ------------------------------------------------------------------------------------------- collect

def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _get(port, path):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        conn.request("GET", path)
        resp = conn.getresponse()
        return resp.status, json.loads(resp.read().decode("utf-8"))
    finally:
        conn.close()


def _read_events(fp, until, deadline):
    """Parsed (name, data) SSE events from the stream `fp` until `until(name)` is true, the stream goes quiet
    (socket timeout) or the deadline passes."""
    events, name, data = [], None, []
    while time.monotonic() < deadline:
        try:
            line = fp.readline()
        except socket.timeout:
            break
        if not line:
            break
        line = line.decode("utf-8").rstrip("\r\n")
        if line.startswith(":"):
            continue  # ping
        if line.startswith("event: "):
            name = line[len("event: "):]
        elif line.startswith("data: "):
            data.append(line[len("data: "):])
        elif line == "" and name is not None:
            events.append((name, json.loads("\n".join(data))))
            if until(name):
                break
            name, data = None, []
    return events


def _unfake(value):
    if isinstance(value, str):
        return value.replace(FAKE_TOKEN, "".join(FAKE_TOKEN_PARTS))
    return value


def _write_events(db):
    w = sqlite3.connect(db)
    try:
        with w:
            for sql, args in EVENT_WRITES:
                w.execute(sql, [_unfake(a) for a in args])
    finally:
        w.close()


def _events_once(port, db):
    """One try: open the stream, write EVENT_WRITES, read the events. None when the server's poll
    happened to run while the transaction committed and split the change over two polls (a poll is
    several SELECTs, not one read transaction), so the sequence is not the one-poll answer."""
    sock = socket.create_connection(("127.0.0.1", port), timeout=EVENT_WAIT)
    try:
        sock.sendall(("GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n\r\n" % (EVENTS_REQUEST, port)).encode("ascii"))
        fp = sock.makefile("rb")
        status = int(fp.readline().split()[1])
        while fp.readline() not in (b"\r\n", b"\n", b""):
            pass  # headers
        out = _read_events(fp, lambda n: n == "hello", time.monotonic() + EVENT_WAIT)
        # The server polls once right after `hello`, then every POLL_SECONDS: write between two polls.
        time.sleep(server.POLL_SECONDS * 0.3)
        _write_events(db)
        # The focused run's stats are the last event of a poll that changed anything.
        out += _read_events(fp, lambda n: n == "stats", time.monotonic() + EVENT_WAIT)
        sock.settimeout(server.POLL_SECONDS * 1.5)
        late = _read_events(fp, lambda n: False, time.monotonic() + server.POLL_SECONDS * 1.5)
        if late or not out or out[-1][0] != "stats":
            return None
        return status, out
    finally:
        sock.close()


def _events(tmp, httpd):
    """The events golden. Each try gets a fresh fixture copy (a try writes to its database)."""
    for attempt in range(5):
        db = F.build(os.path.join(tmp, "events-%d.db" % attempt))
        httpd.db_path = db  # the stream reads the server's database; the other endpoints are done
        got = _events_once(httpd.server_address[1], db)
        if got is not None:
            status, out = got
            return {"request": EVENTS_REQUEST, "status": status, "fake_token_parts": FAKE_TOKEN_PARTS,
                    "writes": [[sql, list(args)] for sql, args in EVENT_WRITES],
                    "events": [{"event": n, "data": normalise_event(n, d)} for n, d in out]}
    raise AssertionError("the events sequence was split over two polls in 5 tries")


def collect():
    """{endpoint: golden document} for every endpoint, from a fresh fixture."""
    tmp = tempfile.mkdtemp(prefix="orca-board-golden-")
    try:
        db = F.build(os.path.join(tmp, "orchestration.db"))
        httpd = server.BoardServer(("127.0.0.1", _free_port()), db)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            port = httpd.server_address[1]
            out = {}
            for endpoint, paths in CASES.items():
                answers = []
                for path in paths:
                    status, body = _get(port, path)
                    answers.append({"request": path, "status": status, "body": normalise(endpoint, body)})
                out[endpoint] = {"endpoint": "/api/" + endpoint, "answers": answers}
            out["events"] = dict({"endpoint": "/api/events"}, **_events(tmp, httpd))
            out["redact"] = redact_cases()
            return out
        finally:
            httpd.shutdown()
            httpd.server_close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def dumps(doc):
    return json.dumps(doc, indent=2, ensure_ascii=False, sort_keys=False) + "\n"


def write(out_dir=GOLDEN_DIR):
    os.makedirs(out_dir, exist_ok=True)
    written = []
    for endpoint, doc in collect().items():
        path = os.path.join(out_dir, endpoint + ".json")
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(dumps(doc))
        written.append(path)
    return written
