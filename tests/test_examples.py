"""The files in examples/ stay valid: the .orcaboard files are what the plugin's editor reads, thresholds.env
names every documented threshold with its default, and examples/service/ is what the printers print today
(dev/make_examples.py --check).

orca-panel/test/examples.test.ts is the plugin side: every block of board-sources.txt parses with the plugin's
own parseSources, and an .orcaboard baseUrl passes its address rules.
"""

import json
import os
import re
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "dev"))

from orca_board import thresholds  # noqa: E402

EXAMPLES = os.path.join(ROOT, "examples")
# The keys the editor reads (readFile in orca_board/static/index.html); every value is a non-empty string.
ORCABOARD_KEYS = {"run", "source", "baseUrl"}


# The sdist ships tests/ but not examples/ or dev/: there is nothing to check then.
needs_examples = unittest.skipUnless(os.path.isdir(EXAMPLES) and os.path.isfile(
    os.path.join(ROOT, "dev", "make_examples.py")), "examples/ is not in this copy")


def read(name):
    with open(os.path.join(EXAMPLES, name), encoding="utf-8") as f:
        return f.read()


@needs_examples
class OrcaboardFiles(unittest.TestCase):
    def test_each_file_is_a_json_object_the_editor_reads(self):
        names = sorted(n for n in os.listdir(EXAMPLES) if n.endswith(".orcaboard"))
        self.assertEqual(names, ["board.orcaboard", "pinned-run.orcaboard"])
        for name in names:
            with self.subTest(name):
                cfg = json.loads(read(name))
                self.assertIsInstance(cfg, dict)
                self.assertLessEqual(set(cfg), ORCABOARD_KEYS)
                for key, value in cfg.items():
                    self.assertIsInstance(value, str, key)
                    self.assertTrue(value.strip(), key)

    def test_default_and_pinned(self):
        self.assertEqual(json.loads(read("board.orcaboard")), {"run": "active"})
        pinned = json.loads(read("pinned-run.orcaboard"))
        self.assertRegex(pinned["run"], r"^run_[0-9a-f]{12}$")
        self.assertTrue(pinned["source"])
        self.assertNotIn(",", pinned["source"])  # a Board sources label cannot hold "," or "="
        self.assertNotIn("=", pinned["source"])


@needs_examples
class Thresholds(unittest.TestCase):
    DEFAULTS = {
        "stalled": thresholds.STALLED_DEFAULT,
        "fanout": thresholds.FANOUT_DEFAULT,
        "depth": thresholds.DEPTH_DEFAULT,
    }

    def env_value(self):
        lines = [l for l in read("thresholds.env").splitlines() if l and not l.startswith("#")]
        self.assertEqual(len(lines), 1, lines)
        m = re.fullmatch(r'%s="([^"]*)"' % thresholds.ENV, lines[0])
        self.assertIsNotNone(m, lines[0])
        return m.group(1)

    def default(self, name):
        key, default = thresholds.NAMES[name][:2]
        return key, (self.DEFAULTS[name] if default is None else default)

    def test_env_names_every_threshold_with_its_default(self):
        value = self.env_value()
        names = [item.split("=")[0] for item in value.split(",")]
        self.assertEqual(sorted(names), sorted(thresholds.NAMES))
        parsed = thresholds.parse([value])
        self.assertEqual(parsed, dict(self.default(n) for n in thresholds.NAMES))

    def test_cli_line_matches_the_env_value(self):
        cli = [l for l in read("thresholds.env").splitlines() if "orca-board --threshold" in l]
        self.assertEqual(len(cli), 1)
        items = re.findall(r"--threshold (\S+)", cli[0])
        self.assertEqual(items, self.env_value().split(","))

    def test_documented_names_match(self):
        # configuration.md's table lists the same names as the env file.
        with open(os.path.join(ROOT, "docs", "reference", "configuration.md"), encoding="utf-8") as f:
            doc = f.read()
        section = doc.split("## Health thresholds", 1)[1].split("\n## ", 1)[0]
        documented = re.findall(r"^\| `([a-z_]+)` \|", section, re.M)
        self.assertEqual(sorted(documented), sorted(thresholds.NAMES))


@needs_examples
class ServiceFiles(unittest.TestCase):
    # The files hold POSIX paths for Linux and macOS; on Windows the printers write native paths, so the
    # comparison runs on the Linux and macOS jobs only.
    @unittest.skipIf(os.name == "nt", "the examples are generated on POSIX")
    def test_service_files_match_the_printers(self):
        import make_examples
        rendered = make_examples.render()
        on_disk = sorted(n for n in os.listdir(os.path.join(EXAMPLES, "service")) if n != "README.md")
        self.assertEqual(on_disk, sorted(rendered))
        for name, text in rendered.items():
            with self.subTest(name):
                with open(os.path.join(EXAMPLES, "service", name), encoding="utf-8", newline="") as f:
                    self.assertEqual(f.read(), text, "run python3 dev/make_examples.py")

    def test_no_machine_paths(self):
        for name in os.listdir(os.path.join(EXAMPLES, "service")):
            text = read(os.path.join("service", name))
            for needle in (os.path.expanduser("~"), sys.executable, ROOT):
                if len(needle) > 3:
                    self.assertNotIn(needle, text, name)


if __name__ == "__main__":
    unittest.main()
