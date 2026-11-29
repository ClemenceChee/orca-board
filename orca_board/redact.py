"""Mask secrets in text the board sends to the browser.

Orca's database holds free text written by agents: task specs, results, worker errors, gate questions and
message bodies. Agents paste command output, environment dumps and config files into that text, so a token
can end up on screen or in an API response. Every string the API returns goes through `scrub()` (unless the
server runs with --no-redact), which replaces each match with a marker such as ``[redacted:github-token]``.

The patterns are deliberately specific (known prefixes and shapes) so ordinary prose is left alone. They are
a safety net, not a guarantee: a secret with no recognisable shape is not found.
"""

import re

MARK = "[redacted:%s]"

# (kind, compiled pattern, replacement). Order matters: specific shapes first, the generic KEY=value last,
# and a later pattern never re-matches a marker an earlier one wrote.
_PATTERNS = []


def _add(kind, pattern, repl=None, flags=0):
    _PATTERNS.append((kind, re.compile(pattern, flags), repl if repl is not None else MARK % kind))


# A PEM private key block. A body cut at BODY_CAP may lose the END line, so an unterminated block is masked
# to the end of the text.
_add("private-key",
     r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----.*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|\Z)",
     flags=re.S)
# scheme://user:password@host -> keep the scheme and host, mask the credentials.
_add("url-credentials", r"\b([a-zA-Z][a-zA-Z0-9+.\-]*://)[^\s/:@\"'<>]+:[^\s/@\"'<>]+@",
     r"\1" + (MARK % "url-credentials") + "@")
_add("anthropic-key", r"\bsk-ant-[A-Za-z0-9_\-]{20,}")
_add("openai-key", r"\bsk-(?=[A-Za-z0-9_\-]*\d)[A-Za-z0-9_\-]{20,}")
_add("github-token", r"\bgh[pousr]_[A-Za-z0-9]{30,255}\b")
_add("github-token", r"\bgithub_pat_[A-Za-z0-9_]{22,255}\b")
_add("aws-access-key", r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")
_add("slack-token", r"\bxox[abprs]-[A-Za-z0-9\-]{10,}")
_add("google-api-key", r"\bAIza[0-9A-Za-z_\-]{35}")
_add("jwt", r"\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}")
_add("bearer-token", r"\b([Bb]earer\s+)(?!\[redacted:)[A-Za-z0-9._~+/\-]{16,}=*",
     r"\1" + (MARK % "bearer-token"))
# aws_secret_access_key = <40 chars>, in any case and with : or =.
_add("aws-secret-key",
     r"(?i)(aws_?secret_?(?:access_?)?key[\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])",
     r"\1" + (MARK % "aws-secret-key"))
# KEY=value and "key": "value" where the key names a token, secret, password or API key. The value must be
# at least 8 characters and not just digits, so `max_tokens=200` or `tokens: 120000` stays readable.
_add("secret",
     r"(?i)(\b[A-Z0-9_.\-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY)[A-Z0-9_]*[\"']?"
     r"\s*[:=]\s*[\"']?)(?!\[redacted:)(?!\d+(?![^\s\"',;&]))([^\s\"',;&]{8,})",
     r"\1" + (MARK % "secret"))


def redact(text):
    """Return `text` with every recognised secret replaced by a marker. Non-strings pass through."""
    if not isinstance(text, str) or not text:
        return text
    for _kind, rx, repl in _PATTERNS:
        text = rx.sub(repl, text)
    return text


def scrub(obj):
    """A copy of a JSON-able value with `redact()` applied to every string value (dict keys are kept)."""
    if isinstance(obj, str):
        return redact(obj)
    if isinstance(obj, dict):
        return {k: scrub(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [scrub(v) for v in obj]
    return obj
