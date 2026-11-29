"""Regenerate the golden API answers in tests/golden/ from the synthetic fixture.

    python3 dev/make_goldens.py

Run it after a deliberate change to what an endpoint returns, then review `git diff tests/golden/`.
tests/test_golden.py fails until the files match the server again. See tests/goldens.py for what is
recorded and how clock- and path-dependent values are normalised. Binds only a free loopback port.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tests import goldens  # noqa: E402

if __name__ == "__main__":
    for path in goldens.write():
        print(os.path.relpath(path))
