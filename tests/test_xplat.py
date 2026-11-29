"""Cross-platform behaviour: default database paths per OS, the SQLite URI, socket options and the
service printers. Paths of other OSes are checked by passing the platform and environment in, so
every test here runs on Linux, macOS and Windows alike.

    python -m unittest tests.test_xplat -v
"""

import base64
import contextlib
import hashlib
import io
import os
import plistlib
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path, PurePosixPath, PureWindowsPath
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from orca_board import board_sql, paths, server, service  # noqa: E402
from tests import fixture_db as F  # noqa: E402
from tests.support import server_env, wait_until_serving  # noqa: E402


class DefaultPathTests(unittest.TestCase):

    def test_linux(self):
        got = paths.candidates("linux", {}, "/home/ada")
        self.assertEqual(got, ["/home/ada/.orca/orchestration.db",
                               "/home/ada/.config/orca/orchestration.db"])

    def test_linux_xdg(self):
        env = {"XDG_DATA_HOME": "/data/ada", "XDG_CONFIG_HOME": "/conf/ada"}
        got = paths.candidates("linux", env, "/home/ada")
        self.assertEqual(got, ["/data/ada/Orca/orchestration.db", "/home/ada/.orca/orchestration.db",
                               "/conf/ada/orca/orchestration.db"])

    def test_macos(self):
        got = paths.candidates("darwin", {}, "/Users/ada")
        self.assertEqual(got, ["/Users/ada/.orca/orchestration.db",
                               "/Users/ada/Library/Application Support/orca/orchestration.db"])

    def test_windows(self):
        env = {"APPDATA": r"C:\Users\Zoë A\AppData\Roaming"}
        got = paths.candidates("win32", env, r"C:\Users\Zoë A")
        self.assertEqual(got, [r"C:\Users\Zoë A\.orca\orchestration.db",
                               r"C:\Users\Zoë A\AppData\Roaming\orca\orchestration.db"])

    def test_windows_without_appdata(self):
        got = paths.candidates("win32", {}, r"C:\Users\ada")
        self.assertEqual(got[-1], r"C:\Users\ada\AppData\Roaming\orca\orchestration.db")

    def test_orca_user_data_overrides_come_first(self):
        env = {"ORCA_USER_DATA_PATH": "/x/profile", "ORCA_USER_DATA": "/y/data"}
        got = paths.candidates("linux", env, "/home/ada")
        self.assertEqual(got[:2], ["/x/profile/orchestration.db", "/y/data/orchestration.db"])

    def test_no_duplicates(self):
        got = paths.candidates("linux", {"ORCA_USER_DATA_PATH": "/home/ada/.orca"}, "/home/ada")
        self.assertEqual(len(got), len(set(got)))

    def test_default_is_first_existing_else_first(self):
        cands = paths.candidates("darwin", {}, "/Users/ada")
        self.assertEqual(paths.default_db("darwin", {}, "/Users/ada", exists=lambda p: p == cands[1]),
                         cands[1])
        self.assertEqual(paths.default_db("darwin", {}, "/Users/ada", exists=lambda p: False), cands[0])

    def test_board_db_env_and_flag_override(self):
        with mock.patch.dict(os.environ, {"ORCA_BOARD_DB": "~/elsewhere.db"}):
            self.assertEqual(server.db_path(), os.path.expanduser("~/elsewhere.db"))
        env = {k: v for k, v in os.environ.items() if k != "ORCA_BOARD_DB"}
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(paths, "default_db", return_value="/from/paths.db"):
            self.assertEqual(server.db_path(), "/from/paths.db")


class NotFoundTests(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="orca-board-xplat-")
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def _main(self, argv, env):
        err = io.StringIO()
        with mock.patch.dict(os.environ, env, clear=True), contextlib.redirect_stderr(err):
            status = server.main(argv)
        return status, err.getvalue()

    def test_default_lists_every_searched_place_and_says_db(self):
        absent = [os.path.join(self.tmp, "a", "orchestration.db"),
                  os.path.join(self.tmp, "b", "orchestration.db")]
        env = {k: v for k, v in os.environ.items() if k != "ORCA_BOARD_DB"}
        with mock.patch.object(paths, "candidates", return_value=absent), \
                mock.patch.object(paths, "default_db", return_value=absent[0]):
            status, err = self._main(["--once"], env)
        self.assertEqual(status, 1)
        self.assertIn("database not found", err)
        for p in absent:
            self.assertIn(p, err)
        self.assertIn("--db", err)

    def test_explicit_db_names_only_that_path(self):
        env = {k: v for k, v in os.environ.items() if k != "ORCA_BOARD_DB"}
        status, err = self._main(["--once", "--db", os.path.join(self.tmp, "absent.db")], env)
        self.assertEqual(status, 1)
        self.assertNotIn("looked for", err)


class SqliteUriTests(unittest.TestCase):

    def test_windows_drive_path(self):
        self.assertEqual(board_sql.sqlite_uri(PureWindowsPath(r"C:\Users\Zoë A\orca\orchestration.db")),
                         "file:///C:/Users/Zo%C3%AB%20A/orca/orchestration.db?mode=ro")

    def test_windows_unc_path(self):
        self.assertEqual(board_sql.sqlite_uri(PureWindowsPath(r"\\server\share\orchestration.db")),
                         "file:////server/share/orchestration.db?mode=ro")

    def test_posix_path_with_specials(self):
        self.assertEqual(board_sql.sqlite_uri(PurePosixPath("/srv/a b/#1/50%/q?.db")),
                         "file:///srv/a%20b/%231/50%25/q%3F.db?mode=ro")

    def test_relative_path_is_made_absolute(self):
        uri = board_sql.sqlite_uri("orchestration.db")
        self.assertTrue(uri.startswith("file:///"), uri)
        self.assertTrue(uri.endswith("/orchestration.db?mode=ro"), uri)

    def test_open_real_path_with_space_and_non_ascii(self):
        tmp = tempfile.mkdtemp(prefix="orca-board-uri-")
        self.addCleanup(shutil.rmtree, tmp, True)
        folder = os.path.join(tmp, "Zoë A")
        try:
            os.mkdir(folder)
        except (UnicodeEncodeError, OSError) as exc:  # a file system without Unicode names
            self.skipTest("cannot create a non-ASCII folder here: %s" % exc)
        db = F.build(os.path.join(folder, "orchestration.db"))
        conn = board_sql.connect(db)
        try:
            self.assertEqual(board_sql.missing_columns(conn), [])
            with self.assertRaises(sqlite3.OperationalError):
                conn.execute("INSERT INTO runs (id, objective) VALUES ('run_guard', 'x')")
        finally:
            conn.close()  # before cleanup: Windows cannot delete an open file
        conn = board_sql.connect(Path(db))  # a pathlib path works too
        conn.close()


class SocketTests(unittest.TestCase):

    def test_posix_sets_reuseaddr(self):
        sock = mock.Mock()
        with mock.patch.object(server, "WINDOWS", False):
            server._exclusive_bind(sock)
        sock.setsockopt.assert_called_once_with(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)

    def test_windows_never_sets_reuseaddr(self):
        sock = mock.Mock()
        excl = getattr(socket, "SO_EXCLUSIVEADDRUSE", -5)
        with mock.patch.object(server, "WINDOWS", True), \
                mock.patch.object(socket, "SO_EXCLUSIVEADDRUSE", excl, create=True):
            server._exclusive_bind(sock)
        sock.setsockopt.assert_called_once_with(socket.SOL_SOCKET, excl, 1)

    def test_port_in_use(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            s.listen(1)
            port = s.getsockname()[1]
            self.assertTrue(server.port_in_use("127.0.0.1", port))
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        self.assertFalse(server.port_in_use("127.0.0.1", port))

    def test_bind_does_no_dns_lookup(self):
        # HTTPServer.server_bind() calls socket.getfqdn(host), a reverse DNS lookup that took ~17 s per
        # server on macOS CI runners. BoardServer must not depend on DNS to start.
        with mock.patch.object(socket, "getfqdn", side_effect=AssertionError("DNS lookup at bind")):
            httpd = server.BoardServer(("127.0.0.1", 0), os.path.join(tempfile.gettempdir(), "x.db"))
        try:
            self.assertEqual(httpd.server_name, "127.0.0.1")
            self.assertEqual(httpd.server_port, httpd.server_address[1])
        finally:
            httpd.server_close()

    def test_board_server_binds_and_closes(self):
        db = os.path.join(tempfile.mkdtemp(prefix="orca-board-bind-"), "x.db")
        self.addCleanup(shutil.rmtree, os.path.dirname(db), True)
        httpd = server.BoardServer(("127.0.0.1", 0), db)
        try:
            self.assertTrue(server.port_in_use("127.0.0.1", httpd.server_address[1]))
        finally:
            httpd.server_close()


class PrinterTests(unittest.TestCase):

    def test_launchd_plist(self):
        with mock.patch.object(sys, "argv", ["/Users/ada/.local/bin/orca-board"]), \
                contextlib.redirect_stderr(io.StringIO()):
            text = service.launchd_plist(8517, "/Users/ada/.orca/orchestration.db", home="/Users/ada")
        plist = plistlib.loads(text.encode("utf-8"))
        self.assertEqual(plist["Label"], service.LAUNCHD_LABEL)
        self.assertEqual(plist["ProgramArguments"][-1].replace("\\", "/").rsplit("/", 1)[-1],
                         "orca-board")
        self.assertEqual(plist["EnvironmentVariables"]["ORCA_BOARD_PORT"], "8517")
        self.assertTrue(plist["EnvironmentVariables"]["ORCA_BOARD_DB"].endswith("orchestration.db"))
        self.assertTrue(plist["RunAtLoad"])
        self.assertEqual(plist["KeepAlive"], {"SuccessfulExit": False})
        self.assertNotIn("--", text.split("<!--", 1)[1].split("-->", 1)[0])  # a valid XML comment

    def test_launchd_plist_escapes_xml(self):
        with mock.patch.object(sys, "argv", ["/opt/a&b/orca-board"]), \
                contextlib.redirect_stderr(io.StringIO()):
            text = service.launchd_plist(8510, "/srv/<x>/orchestration.db", home="/Users/ada")
        self.assertIn("&amp;", text)
        plist = plistlib.loads(text.encode("utf-8"))
        self.assertIn("<x>", plist["EnvironmentVariables"]["ORCA_BOARD_DB"])

    def test_windows_task(self):
        exe = r"C:\Users\Zoë A\AppData\Roaming\uv\tools\orca-board\Scripts\python.exe"
        db = r"C:\Users\Zoë A\.orca\orchestration.db"
        err = io.StringIO()
        with mock.patch.object(sys, "executable", exe), \
                mock.patch.object(service, "_source_parent", return_value=None), \
                mock.patch.object(service.os.path, "exists", return_value=True), \
                mock.patch.object(service.os.path, "abspath", side_effect=lambda p: p), \
                contextlib.redirect_stderr(err):
            line = service.windows_task(8510, db)
        self.assertEqual(line.count("\n"), 2)
        self.assertIn("-ExecutionTimeLimit ([TimeSpan]::Zero)", line.splitlines()[1])
        self.assertTrue(line.startswith('schtasks /Create /TN "Orca Board" /SC ONLOGON /RL LIMITED /F '
                                        '/TR "'), line)
        pyw = exe[:-len("python.exe")] + "pythonw.exe"
        self.assertIn('\\"%s\\" -m orca_board --port 8510 --db \\"%s\\"' % (pyw, db), line)
        self.assertIn("cmd.exe", err.getvalue())

    def test_windows_task_warns_when_too_long(self):
        err = io.StringIO()
        with mock.patch.object(service, "_windows_command", return_value=["C:\\" + "x" * 300]), \
                contextlib.redirect_stderr(err):
            service.windows_task(8510, os.path.join(tempfile.gettempdir(), "o.db"))
        self.assertIn("PowerShell", err.getvalue())

    def test_printers_write_nothing(self):
        tmp = tempfile.mkdtemp(prefix="orca-board-print-")
        self.addCleanup(shutil.rmtree, tmp, True)
        db = os.path.join(tmp, "absent", "orchestration.db")
        out, err = io.StringIO(), io.StringIO()
        for flag in ("--print-systemd-unit", "--print-launchd-plist", "--print-windows-task"):
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                self.assertEqual(server.main([flag, "--db", db]), 0)
        self.assertIn("[Service]", out.getvalue())
        self.assertIn("<plist", out.getvalue())
        self.assertIn("schtasks /Create", out.getvalue())
        self.assertEqual(os.listdir(tmp), [])  # no database, folder or file was created

    def test_printer_flags_are_exclusive(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            server.main(["--print-systemd-unit", "--print-launchd-plist"])


class LineEndingTests(unittest.TestCase):
    """A Windows checkout with core.autocrlf=true used to get CRLF copies of the static files; the CSP
    hashes then did not match the served page and d3.min.js did not match VENDOR.json."""

    def test_page_csp_hashes_the_served_bytes_even_with_crlf(self):
        with open(os.path.join(ROOT, "orca_board", "static", "index.html"), "rb") as fh:
            crlf = fh.read().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        tmp = tempfile.mkdtemp(prefix="orca-board-crlf-")
        self.addCleanup(shutil.rmtree, tmp, True)
        path = os.path.join(tmp, "index.html")
        with open(path, "wb") as fh:
            fh.write(crlf)
        csp = server.page_csp(path)
        for tag in ("script", "style"):
            blocks = re.findall(rb"<%s>(.*?)</%s>" % (tag.encode(), tag.encode()), crlf, re.S)
            self.assertEqual(len(blocks), 1, tag)
            self.assertIn(b"\r\n", blocks[0])
            want = "'sha256-%s'" % base64.b64encode(hashlib.sha256(blocks[0]).digest()).decode()
            self.assertIn(want, csp)

    def test_static_files_are_checked_out_byte_exact(self):
        with open(os.path.join(ROOT, ".gitattributes"), encoding="utf-8") as fh:
            rules = [ln.split() for ln in fh if ln.strip() and not ln.startswith("#")]
        self.assertIn(["orca_board/static/**", "-text"], rules)
        self.assertIn(["*", "text=auto", "eol=lf"], rules)


class SignalTests(unittest.TestCase):

    @unittest.skipIf(sys.platform == "win32",
                     "Windows cannot deliver SIGTERM to another process (terminate() is TerminateProcess)")
    def test_sigterm_is_a_clean_exit(self):
        tmp = tempfile.mkdtemp(prefix="orca-board-sig-")
        self.addCleanup(shutil.rmtree, tmp, True)
        db = F.build(os.path.join(tmp, "orchestration.db"))
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        proc = subprocess.Popen([sys.executable, "-m", "orca_board", "--port", str(port), "--db", db],
                                cwd=tmp, env=server_env(ROOT),
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            wait_until_serving(proc, port)  # serving means the SIGTERM handler is installed
            proc.send_signal(signal.SIGTERM)
            self.assertEqual(proc.wait(timeout=10), 0)
            self.assertNotIn(b"Traceback", proc.stderr.read())
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)
            proc.stderr.close()


class StdioTests(unittest.TestCase):

    def test_pythonw_has_no_stdio(self):
        with mock.patch.object(sys, "stdout", None), mock.patch.object(sys, "stderr", None):
            server._usable_stdio()
            try:
                sys.stderr.write("dropped\n")
                sys.stdout.write("dropped\n")
            finally:
                sys.stdout.close()
                sys.stderr.close()


if __name__ == "__main__":
    unittest.main()
