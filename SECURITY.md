# Security policy

## Supported versions

Security fixes go into the latest release. Orca Board is young; please upgrade to the newest version before reporting.

| Version | Supported |
|---|---|
| Latest release (0.x) | Yes |
| Older releases | No: upgrade first |
| Unreleased `main` | Best effort |

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub's private vulnerability reporting:
<https://github.com/ClemenceChee/orca-board/security/advisories/new> (the repository's **Security** tab, then
**Report a vulnerability**).

Include what you found, how to reproduce it, the version (`orca-board --version`) and the impact you see. You will get
an acknowledgement within a week, and we will agree on a disclosure date once a fix is ready. Please use synthetic
data in reports: never paste a real Orca database, real task text or a real token.

## Scope

The threat model, with what each defence covers, is in [docs/explanation/security.md](docs/explanation/security.md).

Particularly relevant:

- Any way to make the board **write** to Orca's database or run a command.
- Script injection: database text (task titles, specs, message bodies) rendered as HTML instead of text, or anything
  that gets script past the page's Content-Security-Policy.
- The server reading files outside the database, the page and `vendor/d3.min.js`, for example through path traversal.
- Reading board data from another web page: a way around the Host and Origin checks (DNS rebinding), CORS, or
  framing protections.
- A secret in Orca data that reaches the browser or the API **unredacted** while redaction is on, when it has one of
  the recognised shapes (GitHub, OpenAI, Anthropic, AWS, Slack, Google, JWT, PEM, Bearer, URL credentials,
  `*TOKEN*=`-style pairs).
- A way for one client to exhaust the server despite the limits (event-stream cap, request size, socket timeout).
- Supply chain: the vendored d3 not matching its recorded hash, or a workflow that can be abused to publish or push.
- Tokens or personal data committed to this repository.

## By design, not a vulnerability

- **No authentication.** The board binds `127.0.0.1` only and anyone who can reach that port can read every run.
  Exposing it beyond your machine is your choice; see [remote access](docs/guides/remote-access.md).
- **Redaction is pattern matching.** A secret without a recognisable shape (a plain password in prose, a custom token
  format) is shown as written. Also by design: `--no-redact` showing secrets, and hosts you add with `--allow-host`
  being trusted.
- **Other local users and processes** that can connect to `127.0.0.1` or read your home directory.
- SQLite creating or updating the `-shm` file beside a WAL database; every reader does this.
