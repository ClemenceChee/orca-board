# Contributing to Orca Board

Thanks for helping. Bug reports, ideas, docs fixes and code are all welcome. By taking part you agree to follow the
[code of conduct](CODE_OF_CONDUCT.md).

## The hard rule: the board stays read-only

Orca Board must never change Orca's state. A pull request that breaks any of these is not merged, whatever else it
does:

- **All SQL lives in `orca_board/sql/*.sql` (run by `board_sql.py`), and every statement is a `SELECT`** (or a
  read-only `PRAGMA`). No `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `CREATE`, `DROP`, `ALTER`, `ATTACH` or write
  `PRAGMA`, and no SQL anywhere else.
- **Connections stay `mode=ro` with `PRAGMA query_only=ON`.** Do not open the database any other way.
- **`server.py` contains no SQL and never runs Orca or any other process** (`subprocess`, `os.system` and the like).
  The one exception is `orca_board/terminals.py`, which runs Orca's read-only `terminal list --json` (argument list,
  no shell, no stdin, cached); do not add another.
- **The server answers `GET` and `HEAD` only.** No endpoint changes state.
- **Tests never touch your real database.** Anything that needs real data works on a sqlite backup-API copy in a temp
  directory.

The test suite checks most of this automatically (see [architecture](docs/explanation/architecture.md#the-read-only-guarantee)).

## Development setup

You need Python 3.9+ and, for the panel tests, Node.js 22 or newer. There is nothing to install.

```sh
git clone https://github.com/Contextum-AI/orca-board && cd orca-board
python3 dev/mock_api.py          # synthetic data on http://127.0.0.1:8519
```

The mock serves `index.html` with a scripted run that shows every board effect within a minute, so you can work on the
front end without Orca. `python3 server.py` runs the real server against `~/.orca/orchestration.db`.

## Tests

```sh
python3 -m unittest -v                          # the full suite; needs no Orca install
ORCA_BOARD_TEST_LIVE=1 python3 -m unittest -v   # adds a smoke test on a copy of your real database
node --test 'tests/plugin/**/*.test.ts'         # the Orca plugin: local reader vs tests/golden, relay, page adapter, compact tree
python3 dev/make_goldens.py                     # rewrite tests/golden/ after a deliberate change to an API answer
```

`tests/golden/` holds the server's answers for the synthetic fixture; `tests/test_golden.py` fails when an answer
changes, and `tests/plugin/local.test.ts` fails when the plugin's local reader answers differently. If the change
is intended, regenerate them, make the Node reader (`orca-panel/src/local/board.ts`) match, and review
`git diff tests/golden/` with the rest of the change. The Node test builds the fixture with `python3` (set `PYTHON`
to use another interpreter).

Run them before you open a pull request; CI runs the same commands.

## Where things live

| Path | What |
|---|---|
| `orca_board/board_sql.py` | Runs the queries, `REQUIRED_COLUMNS` (every column the board reads), row-to-object shaping |
| `orca_board/sql/` | Every SQL statement, one query per file (shared with the plugin's local reader, `orca-panel/src/local/`) |
| `orca_board/redact.json` | The redaction patterns, portable between Python and JavaScript; `redact.py` applies them |
| `orca_board/server.py` | The HTTP server, SSE loop and CLI; no SQL |
| `orca_board/demo.py` | The synthetic run of `--demo` and the mock (timeline and health flags in its docstring) |
| `orca_board/units.py` | The unit `--print-systemd-unit` prints |
| `orca_board/static/index.html` | The whole front end (HTML, CSS, JavaScript) |
| `orca_board/static/vendor/` | d3 v7 modules bundled by `dev/d3/build.mjs`, and their licence; do not edit by hand |
| `dev/sync_plugin.py` | Copies the page, d3, the SQL and `redact.json` into `orca-panel/shared/`; run it after changing one |
| `dev/d3/` | Builds `orca_board/static/vendor/d3.js` from pinned d3 modules (`npm ci && node build.mjs`); add a d3 function the page needs to `entry.js`, rebuild, then run `dev/sync_plugin.py` |
| `server.py` | Shim so `python3 server.py` runs the package from a clone |
| `pyproject.toml` | Packaging for `uvx` / `pipx` (hatchling) |
| `dev/mock_api.py` | The mock: the real server on `demo.py`'s run, port 8519, no badge |
| `dev/make_goldens.py` | Rewrites the golden API answers in `tests/golden/` |
| `tests/` | The Python test suite |
| `orca-panel/` | The Orca plugin folder, all Orca installs: manifest `orca-plugin.json`, worker and relay, the built-in local reader (`src/local/`), compact panel, `.orcaboard` editor, listing images (`assets/`), copies of the shared files (`shared/`) |
| `tests/plugin/` | The plugin's plain-Node tests (outside the plugin folder, so they are not installed) |
| `dev/orca_frame_sim.mjs` | Tries the plugin's full-board views in a browser with a stand-in `window.orca` |
| `docs/` | User documentation: getting started, guides, reference, explanation |

A change to the API's shape updates [docs/reference/api.md](docs/reference/api.md) and both readers in the same pull request. A new
column read from Orca goes into `REQUIRED_COLUMNS` and [docs/reference/data-map.md](docs/reference/data-map.md).

## Style

- Python: standard library only, Python 3.9 compatible (no `match`, no `X | Y` unions evaluated at run time, no
  `tomllib` or `datetime.UTC`). No new runtime dependencies.
- Front end: plain JavaScript in `index.html`, no build step, no CDN. Render database text with `textContent`, never as
  HTML.
- Screenshots and GIFs come from `dev/mock_api.py`, never from a real database.
- Keep commits focused, with a message that says what changed and why.

## Pull requests

1. Open an issue first for anything larger than a small fix, so we can agree on the approach.
2. Branch from `main`, make the change, run the tests.
3. Fill in the pull request template, including how you checked the read-only rule.

## Releasing

1. Raise the version in `orca_board/__init__.py` and `orca-panel/orca-plugin.json` (a test checks they match), move
   `[Unreleased]` in `CHANGELOG.md` to the new version, and merge.
2. Tag the merge on `main` and push the tag (`git tag vX.Y.Z && git push origin vX.Y.Z`). `release.yml` publishes to
   PyPI and creates the GitHub Release; Orca's plugin directory picks up the tag on its next run.
3. Pin the release in this repository's catalog, `orca-catalog.json`, which Git installs of the plugin go through
   (Orca installs a plugin in a subfolder only from a catalog): check out the tag, run
   `orca-ide plugin release-entry orca-panel`, add the printed entry first in `releases`, and merge that to `main`.
   Catalog installs update to it 12 hours later.

## Good first issues

Ideas that need no deep knowledge of the code:

- Add a test for a handle form the server does not resolve yet, and resolve it.
- Add a "copy link to this task" button to the side panel.
- Let the ticker filter by message type.
- Add a filter box that dims tasks not matching a search term.
- Move focus between task cards with the arrow keys.
- Report the Orca version (when the database records it) in `/api/health`.
- Add a troubleshooting entry for a problem you hit and solved.

Issues labelled `good first issue` on GitHub are the up-to-date list.
