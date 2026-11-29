"""The server's answers match the golden files in tests/golden/, and the SQL files are sound.

The golden files are the contract for any other reader of Orca's database (the plugin's local reader,
orca-panel/src/local/, checked by orca-panel/test/local.test.ts): it must give the same answers for the same fixture. When an answer
changes on purpose, regenerate them with `python3 dev/make_goldens.py` and review the diff.
"""

import json
import os
import re
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from orca_board import board_sql  # noqa: E402
from tests import goldens  # noqa: E402

SQL_DIR = os.path.join(ROOT, "orca_board", "sql")
REGENERATE = "out of date: if the change is intended, run python3 dev/make_goldens.py and review the diff"


class GoldenTests(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.answers = goldens.collect()

    def stored(self, name):
        with open(os.path.join(goldens.GOLDEN_DIR, name + ".json"), encoding="utf-8") as fh:
            return json.load(fh)

    def check(self, name):
        want = self.stored(name)
        have = json.loads(goldens.dumps(self.answers[name]))
        if "answers" in want:
            self.assertEqual([a["request"] for a in have["answers"]], [a["request"] for a in want["answers"]],
                             "tests/golden/%s.json %s" % (name, REGENERATE))
            for h, w in zip(have["answers"], want["answers"]):
                self.assertEqual(h, w, "%s: tests/golden/%s.json %s" % (w["request"], name, REGENERATE))
        self.assertEqual(have, want, "tests/golden/%s.json %s" % (name, REGENERATE))

    def test_snapshot(self):
        self.check("snapshot")

    def test_history(self):
        self.check("history")

    def test_health(self):
        self.check("health")

    def test_profiles(self):
        self.check("profiles")

    def test_events(self):
        self.check("events")
        self.assertEqual([e["event"] for e in self.stored("events")["events"]],
                         ["hello", "message", "task", "dispatch", "gate", "run", "stats"])

    def test_redact_cases(self):
        self.check("redact")

    def test_every_golden_file_is_written(self):
        names = sorted(n[:-5] for n in os.listdir(goldens.GOLDEN_DIR) if n.endswith(".json"))
        self.assertEqual(names, sorted(self.answers))

    def test_goldens_are_normalised(self):
        """Nothing clock- or path-dependent left in: generated_at and idle_s replaced, no temp folder."""
        for name in self.answers:
            text = goldens.dumps(self.answers[name])
            self.assertNotIn("orca-board-golden-", text, name)
            for m in re.finditer(r'"(generated_at|idle_s)": ([^,}\n]+)', text):
                self.assertEqual(m.group(2), json.dumps(goldens.NOW), (name, m.group(0)))
        self.assertEqual(self.stored("health")["answers"][0]["body"]["db"], goldens.DB)


class SqlFileTests(unittest.TestCase):

    def files(self):
        return sorted(n[:-4] for n in os.listdir(SQL_DIR) if n.endswith(".sql"))

    def test_every_file_is_loaded_and_every_query_has_a_file(self):
        self.assertEqual(self.files(), sorted(board_sql.SQL_NAMES))
        self.assertEqual(sorted(board_sql.SQL), sorted(board_sql.SQL_NAMES))

    def test_files_have_a_header_and_a_query(self):
        for name in self.files():
            with open(os.path.join(SQL_DIR, name + ".sql"), encoding="utf-8") as fh:
                raw = fh.read()
            self.assertTrue(raw.startswith("-- "), "%s.sql: starts with a -- comment saying what it is" % name)
            self.assertTrue(raw.endswith("\n") and "\r" not in raw, name)
            sql = board_sql.sql_text(raw)
            self.assertEqual(sql, board_sql.SQL[name])
            self.assertNotIn("--", sql, "%s.sql: comments only in the header" % name)
            self.assertRegex(sql, r"^(SELECT|WITH|d AS \(|, ranked AS \()", name)

    def test_no_write_sql_in_files(self):
        # The same check tests/test_board.py makes on the Python sources.
        upper = re.compile(r"\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|ATTACH)\b")
        stmt = re.compile(r"\b(insert\s+(or\s+\w+\s+)?into|update\s+\w+\s+set|delete\s+from|"
                          r"create\s+(table|index|view|trigger|temp)|drop\s+(table|index|view|trigger)|"
                          r"alter\s+table|replace\s+into|attach\s+(database\s+)?['\"?:]|vacuum|pragma\s+\w+\s*=)\b",
                          re.IGNORECASE)
        for name in self.files():
            with open(os.path.join(SQL_DIR, name + ".sql"), encoding="utf-8") as fh:
                src = fh.read()
            self.assertIsNone(upper.search(src), "%s.sql contains a write SQL keyword" % name)
            self.assertIsNone(stmt.search(src), "%s.sql has a write statement" % name)

    def test_placeholders(self):
        """Only the two documented text placeholders, and only where they belong."""
        for name, sql in board_sql.SQL.items():
            found = set(re.findall(r"\{(\w+)\}", sql))
            want = {"profile_dispatch_rows": {"scope"}, "profile_group_stats": {"key"}}.get(name, set())
            self.assertEqual(found, want, name)


if __name__ == "__main__":
    unittest.main()
