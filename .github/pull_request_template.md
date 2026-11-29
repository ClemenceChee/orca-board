## What and why

<!-- What this changes and the problem it solves. Link the issue: Fixes #123 -->

## How I tested it

- [ ] `python3 -m unittest -v` passes
- [ ] `node --test 'orca-panel/test/**/*.test.ts'` passes (if `orca-panel/` changed)
- [ ] Checked the change in the browser on `python3 dev/mock_api.py` (if the page changed)

## Read-only rule

- [ ] All SQL is in `board_sql.py` and every statement is a `SELECT`
- [ ] No new database connection mode, no write endpoint, no `subprocess` or Orca command
- [ ] New columns read from Orca are in `REQUIRED_COLUMNS` and `docs/reference/data-map.md`

## Docs

- [ ] API changes are in `docs/reference/api.md`
- [ ] User-visible changes are in `CHANGELOG.md` under Unreleased
- [ ] Screenshots, if any, come from the mock, not a real database
