# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- README and getting-started: the replay scrubber offers 1× to 1800× (60× by default), not "up to 60×".
- Synthetic mock (`dev/mock_api.py`): the T1 task, its result, the G1 gate and its message use neutral wording
  ("T1 evaluate existing tools") instead of naming other projects.
- Re-shot `docs/demo.gif`, the six `docs/screenshots/*.png` and `docs/assets/social-preview.png` from the updated
  mock, at the same sizes and themes. The new replay screenshot has no overlapping cards.

## [0.1.0] - 2026-11-29

First public release.

### Added

- Read-only server (`server.py`, Python standard library only) on `127.0.0.1:8510`, with `/api/snapshot`,
  `/api/events` (Server-Sent Events), `/api/history` and `/api/health`.
- All SQL in `board_sql.py`: SELECT-only, connections opened with `mode=ro` and `PRAGMA query_only=ON`, and a
  `REQUIRED_COLUMNS` schema check reported by `/api/health` (`schema_ok`, `missing`).
- Board page (`index.html`, d3 7.9.0 vendored): a left-to-right task tree by `parent_id` with dependency edges,
  worker badges (agent, model, presence, retries), worker-spawned workers, pulses, completion flashes and failure
  shakes, message particles by type, decision-gate diamonds, a side panel, an event ticker, a replay scrubber, dark
  mode and reduced-motion support.
- Live stats strip for the focused run: tasks, workers, messages, gates and timing.
- Synthetic mock server (`dev/mock_api.py`, port 8519) for development and screenshots.
- Test suite: `python3 -m unittest -v`, with an optional live smoke test on a copy of the real database
  (`ORCA_BOARD_TEST_LIVE=1`).
- Experimental Orca sidebar plugin (`orca-panel/`) that reads the board's API.
- Hardened systemd user unit.
- Documentation, licence (MIT) and community files.

[Unreleased]: https://github.com/ClemenceChee/orca-board/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ClemenceChee/orca-board/releases/tag/v0.1.0
