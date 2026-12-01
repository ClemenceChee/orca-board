"""Runs started from inside a worker: board_sql.started_by on the synthetic fixture.

The fixture covers a terminal worker (RUN_CHILD, started by D3). These cases change a copy: a session worker
(Orca's structured sessions, named `orca_session_id:<id>`, in a column older Orca versions lack), the same
run on a schema without that column, and a run whose coordinator handle is one of its own workers.
tests/plugin/local.test.ts asks the plugin's local reader the session case too.
"""

import contextlib
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from orca_board import board_sql  # noqa: E402
from tests import fixture_db as F  # noqa: E402

RUN_SESSION = "run_5e5510000001"


class StartedByTests(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.path = os.path.join(self.tmp, "orchestration.db")
        F.build(self.path)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, *statements):
        # closing(): `with sqlite3.connect()` only commits, and Python 3.13+ warns about an unclosed connection.
        with contextlib.closing(sqlite3.connect(self.path)) as conn, conn:
            for sql, args in statements:
                conn.execute(sql, args)

    def started(self):
        conn = board_sql.connect(self.path)
        try:
            return {r["id"]: r["started_by"] for r in board_sql.runs(conn)}
        finally:
            conn.close()

    def session_run(self):
        self.write(("INSERT INTO runs (id, objective, coordinator_handle, created_at, updated_at)"
                    " VALUES (?, 'Synthetic: session run', NULL, '2025-06-01 10:30:00', '2025-06-01 10:30:00')",
                    (RUN_SESSION,)),
                   ("INSERT INTO run_coordinator_handles VALUES (?, 'orca_session_id:sess-docs', '2025-06-01 10:30:00')",
                    (RUN_SESSION,)))

    def test_a_terminal_worker_started_the_child_run(self):
        self.assertEqual(self.started()[F.RUN_CHILD], {"run_id": F.RUN_ACTIVE, "dispatch_id": F.D3, "task_id": F.T_UI})

    def test_a_session_worker_started_a_run(self):
        self.write(("ALTER TABLE dispatch_contexts ADD COLUMN assignee_orca_session_id TEXT", ()),
                   ("UPDATE dispatch_contexts SET assignee_orca_session_id = 'sess-docs' WHERE id = ?", (F.D5,)))
        self.session_run()
        self.assertEqual(self.started()[RUN_SESSION], {"run_id": F.RUN_ACTIVE, "dispatch_id": F.D5, "task_id": F.T_DOCS})

    def test_without_the_session_column_the_run_has_no_starter(self):
        self.session_run()
        self.assertIsNone(self.started()[RUN_SESSION])

    def test_a_run_is_not_started_by_its_own_worker(self):
        self.write(("INSERT INTO run_coordinator_handles VALUES (?, ?, '2025-06-01 09:59:00')", (F.RUN_ACTIVE, F.TERM_W1)))
        self.assertIsNone(self.started()[F.RUN_ACTIVE])

    def test_a_terminal_reused_after_the_run_did_not_start_it(self):
        # TERM_W3 works again two days later, for another run: D3 still started RUN_CHILD.
        self.write(("INSERT INTO dispatch_contexts (id, run_id, task_id, status, assignee_handle, created_at)"
                    " VALUES ('ctx_later0000001', ?, NULL, 'dispatched', ?, '2025-06-03 09:00:00')",
                    (F.RUN_EMPTY, F.TERM_W3)))
        self.assertEqual(self.started()[F.RUN_CHILD], {"run_id": F.RUN_ACTIVE, "dispatch_id": F.D3, "task_id": F.T_UI})

    def test_one_run_asked_alone_gives_the_same_answer(self):
        conn = board_sql.connect(self.path)
        try:
            self.assertEqual(board_sql.run(conn, F.RUN_CHILD)["started_by"]["dispatch_id"], F.D3)
        finally:
            conn.close()


class ResolverTests(unittest.TestCase):
    """The started run's coordinator is the other run's worker terminal: each run sees its own role for it."""

    def test_a_worker_terminal_is_the_coordinator_in_the_run_it_started(self):
        tmp = tempfile.mkdtemp()
        try:
            path = os.path.join(tmp, "orchestration.db")
            F.build(path)
            conn = board_sql.connect(path)
            res = board_sql.Resolver(conn)
            self.assertEqual(res.resolve(F.TERM_W3, F.RUN_CHILD), {"kind": "coordinator", "id": F.RUN_CHILD})
            self.assertEqual(res.resolve(F.TERM_W3, F.RUN_ACTIVE), {"kind": "dispatch", "id": F.D3})
            self.assertEqual(res.resolve(F.TERM_W3), {"kind": "dispatch", "id": F.D3})
            conn.close()
            # A worker whose terminal is also bound as a coordinator of its own run stays the worker.
            with contextlib.closing(sqlite3.connect(path)) as w, w:
                w.execute("INSERT INTO run_coordinator_handles VALUES (?, ?, '2025-06-01 09:59:00')", (F.RUN_ACTIVE, F.TERM_W1))
            conn = board_sql.connect(path)
            self.assertEqual(board_sql.Resolver(conn).resolve(F.TERM_W1, F.RUN_ACTIVE), {"kind": "dispatch", "id": F.D1})
            conn.close()
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
