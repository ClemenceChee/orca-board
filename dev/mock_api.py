#!/usr/bin/env python3
"""Mock Orca Board API for frontend development (stdlib only).

The real board server (orca_board/server.py) on the synthetic run of orca_board/demo.py, the same data
as `orca-board --demo`: index.html, /vendor/* and the endpoints of docs/reference/api.md, with the
server's own event stream, CSP, Host check and redaction. It never opens ~/.orca/orchestration.db.
Unlike --demo, the mock shows no "demo data" badge (screenshots for the docs) and never starts over.

    python3 dev/mock_api.py            # http://127.0.0.1:8519/
    python3 dev/mock_api.py --port 8520 --name Remote   # a second board source for the Orca plugin
    python3 dev/mock_api.py --port 8520 --name Remote --shared-runs   # shares one run id with other
                                         # --shared-runs mocks, as a desktop Orca that keeps copies of a
                                         # remote runtime's runs does; the board lists it once

The timeline and the health flags it shows are listed in orca_board/demo.py.
"""

import argparse
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from orca_board import demo, server, sources  # noqa: E402

DEFAULT_PORT = 8519
FORBIDDEN_PORT = 8510  # the real server's port; the mock never takes it

# Run ids of the default mock; set_run_ids() changes them for a --name / --shared-runs mock.
R1, R2, COORD_TERM = demo.run_ids("Mock", False)


def set_run_ids(name, shared):
    """Run ids per mock (demo.run_ids): the default mock keeps the fixed ids, a named one gets its own."""
    global R1, R2, COORD_TERM
    R1, R2, COORD_TERM = demo.run_ids(name, shared)


def main():
    ap = argparse.ArgumentParser(description="Mock Orca Board API (synthetic data)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("MOCK_PORT", DEFAULT_PORT)))
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--name", default="Mock", help="prefix of the run objectives (two mocks: --name Desktop, --name Remote)")
    ap.add_argument("--shared-runs", action="store_true",
                    help="keep the live run's id and objective the same as other --shared-runs mocks; the other "
                         "run gets an id of its own (without this, a mock with a --name has only ids of its own)")
    a = ap.parse_args()
    name = a.name[:40] or "Mock"
    set_run_ids(name, a.shared_runs)
    if a.port == FORBIDDEN_PORT:
        sys.exit("mock_api: port %d belongs to the real server; pick another" % FORBIDDEN_PORT)
    if os.environ.get("MOCK_VERBOSE"):
        os.environ["ORCA_BOARD_LOG"] = "1"
    run = demo.DemoRun(name, a.shared_runs, cycle=0, marker=False)
    print("mock_api: http://%s:%d/ (synthetic data)" % (a.host, a.port), flush=True)
    sys.exit(server.serve(None, a.port, host=a.host, board_sources=sources.Sources(name, []), demo_run=run))


if __name__ == "__main__":
    main()
