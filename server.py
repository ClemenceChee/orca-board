#!/usr/bin/env python3
"""Run Orca Board from a clone: `python3 server.py` takes the same flags as `orca-board`.

The code lives in the orca_board package; this file only starts it.
"""

from orca_board.server import main

raise SystemExit(main())
