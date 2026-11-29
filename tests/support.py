"""Helpers shared by the test modules."""

import http.client
import os
import signal
import sys
import time

READY_TIMEOUT = 30.0  # macOS and Windows CI runners can take many seconds to start a Python process


def wait_until_serving(proc, port, timeout=READY_TIMEOUT):
    """Block until the board started as `proc` answers GET /api/health on 127.0.0.1:`port`.

    /api/health is answered only from inside serve_forever(), which runs after the server has bound
    and listened and has installed its signal handlers, so a 200 here means the server is fully
    up. Readiness is never probed with a test bind() of the port: on macOS (BSD sockets) two
    SO_REUSEADDR sockets cannot bind the same port, so a probe bind fails while the server does its
    own startup check, which looks like "in use" too early and can make the server's check fail.

    Each attempt has a short timeout, so one slow attempt cannot use up the whole deadline. Raises
    AssertionError with the last attempt's HTTP status or error and the server's stderr (with a
    stack dump of every thread when the server is stuck) if it exits or does not answer in time."""
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise AssertionError("server exited with %s before it was ready: %s"
                                 % (proc.returncode, _stderr(proc)))
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            conn.request("GET", "/api/health")
            resp = conn.getresponse()
            resp.read()
            if resp.status == 200:
                return
            last = "HTTP %d %s" % (resp.status, resp.reason)
        except (OSError, http.client.HTTPException) as exc:
            last = repr(exc)
        finally:
            conn.close()
        time.sleep(0.1)
    raise AssertionError("server on port %d not ready after %g s (last attempt: %s); its stderr:\n%s"
                         % (port, timeout, last, _stop_and_read(proc)))


def server_env(root, **extra):
    """Environment for a board subprocess: the source tree importable, and faulthandler on, so the
    SIGABRT that _stop_and_read() sends makes a stuck server print every thread's stack."""
    env = dict(os.environ, PYTHONPATH=root, PYTHONFAULTHANDLER="1", PYTHONUNBUFFERED="1")
    env.update(extra)
    return env


def _stop_and_read(proc):
    """Stop a server that did not become ready and return its stderr. On POSIX it is sent SIGABRT
    first: with PYTHONFAULTHANDLER=1 (server_env) it dumps where each thread is stuck."""
    if proc.poll() is None:
        try:
            if sys.platform != "win32":
                proc.send_signal(signal.SIGABRT)
                proc.wait(timeout=10)
        except Exception:  # noqa: BLE001 - diagnostics only; fall through to terminate
            pass
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:  # noqa: BLE001
                proc.kill()
                proc.wait(timeout=10)
    return _stderr(proc) or "(empty)"


def _stderr(proc):
    try:
        return proc.stderr.read().decode("utf-8", "replace") if proc.stderr else ""
    except (OSError, ValueError):
        return ""
