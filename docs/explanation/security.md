# Security model

For people deciding whether to run the board, and for contributors changing the server. How to report a
vulnerability: [SECURITY.md](../../SECURITY.md).

## What the board is

A read-only HTTP server on `127.0.0.1` with **no authentication**. It reads Orca's database (opened `mode=ro`, with
`PRAGMA query_only`), serves one page and four JSON/SSE endpoints, and never writes anything or runs commands.
Anyone who can reach the port can read every run, so the protections below are about who *can* reach it, and what
they get when they do.

## Threats and what stops them

| # | Threat | Defence |
|---|---|---|
| a | **DNS rebinding.** A web page you visit points its own hostname at `127.0.0.1` and reads `/api/*` as if it were the same site. Message bodies can hold secrets. | Every request must carry `Host: 127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` (plus hosts you add with `--allow-host`). Anything else gets `421` with a plain-text note naming the fix, and no data. An `/api/*` request with an `Origin` header must come from one of those hosts too, or it gets `403`. No CORS headers are ever sent. |
| b | **Framing and embedding** by another site (clickjacking, reading pixels). | `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on every response; `Cross-Origin-Resource-Policy: same-origin` and `Cross-Origin-Opener-Policy: same-origin`. |
| c | **Secrets inside Orca data**: tokens pasted into task specs, results, worker errors, gate questions or message bodies, shown on screen or sent over the API. | Redaction is **on by default**: every string the API returns (and `--once` prints) goes through `orca_board/redact.py`, which replaces GitHub, OpenAI, Anthropic, AWS, Slack and Google keys, JWTs, PEM private keys, Bearer tokens, `user:password@` in URLs and `*TOKEN*=`, `*SECRET*=`, `*PASSWORD*=`, `*API_KEY*=` values with markers such as `[redacted:github-token]`. `--no-redact` turns it off and prints a warning. Pattern matching is a safety net: a secret with no recognisable shape gets through. |
| d | **Path traversal** or odd paths in static serving. | The server sends exactly three paths (`/`, `/index.html`, `/vendor/d3.min.js`) from a fixed table. Paths with `..`, `%`-encoding, backslashes or other unexpected characters get `400`; every other path gets `404`. Nothing is looked up on disk from the request. |
| e | **Resource exhaustion.** | At most 16 concurrent `/api/events` streams (`503` with `Retry-After` beyond that); request target capped at 2048 bytes (`414`); `messages=` clamped to 0–2000; a 30-second socket timeout closes idle connections and streams whose client stopped reading. |
| f | **Supply chain.** | No runtime dependencies. d3 7.9.0 is vendored with its sha256 recorded in `orca_board/static/vendor/VENDOR.json` and checked by a test. GitHub Actions are pinned to full commit SHAs, workflows default to `contents: read`, and Dependabot proposes action updates weekly. |
| g | **The repo leaking tokens or personal data.** | `.gitignore` excludes `.env*`, keys, certificates and every database file; the `Security` workflow runs gitleaks over the whole git history and CodeQL over the Python and JavaScript on every push and pull request; the tests build their synthetic database at run time and assemble fake secrets from pieces. |

The page itself runs under a strict policy: `default-src 'none'`, scripts and styles only from the server itself or
the page's own inline blocks (allowed by sha256 hashes computed when the server starts), `connect-src 'self'`,
`img-src 'self' data:`, `base-uri 'none'`, `form-action 'none'`. Database text is always inserted as text, never as
HTML. Other responses carry `default-src 'none'`, plus `X-Content-Type-Options: nosniff`, `Referrer-Policy:
no-referrer`, and `Cache-Control: no-store`.

## Out of scope

- **Other users and processes on the same machine.** Anything that can open a socket to `127.0.0.1` can read the
  board, and anything that can read your home directory can read Orca's database directly.
- **Exposing the board yourself.** A reverse proxy or port forward that publishes the port publishes your runs.
  [Remote access](../guides/remote-access.md) keeps it private; add the proxy's or tunnel's host name with
  `--allow-host`.
- **A compromised browser or browser extension**, which can read any page you open.

## When you add something

- A new endpoint goes through the same handler, so it inherits the Host, Origin and header checks; return its data
  through `_json()` or `_event()` so it is redacted.
- A new static file has to be added to `STATIC_FILES` in `server.py`; nothing else is served.
- A new inline `<script>` or `<style>` block is hashed automatically; inline event handlers (`onclick=`), `style=`
  attributes and external URLs are blocked by the policy and rejected by `tests/test_security.py`.
