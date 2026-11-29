// The redaction patterns (orca_board/redact.json) are shared by the Python server and, from phase 2 of
// the install plan, the plugin's local reader. These tests check that JavaScript reads every pattern the
// way Python does: each compiles as a RegExp with the u flag, and applying them in order to the shared
// cases (tests/golden/redact.json, written by dev/make_goldens.py from Python's redact()) gives exactly
// Python's output. tests/test_redact_data.py is the Python side of the same check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

type Pattern = { kind: string, pattern: string, flags: string, replacement?: string }
const data = JSON.parse(readFileSync(new URL('../../orca_board/redact.json', import.meta.url), 'utf8')) as
  { marker: string, patterns: Pattern[] }
const golden = JSON.parse(readFileSync(new URL('../../tests/golden/redact.json', import.meta.url), 'utf8')) as
  { cases: { pieces: string[], want: string }[] }

// u: \s, \b, \d and character classes as Unicode code points, and strict syntax (an escape that means
// nothing, such as \", is an error instead of a silent literal). g: replace every match, as re.sub does.
const compiled = data.patterns.map(p => ({
  kind: p.kind,
  rx: new RegExp(p.pattern, p.flags + 'gu'),
  repl: p.replacement ?? data.marker.replace('{kind}', p.kind),
}))

function redact (text: string): string {
  for (const p of compiled) text = text.replace(p.rx, p.repl)
  return text
}

test('every redaction pattern compiles in JavaScript, with and without the u flag', () => {
  assert.ok(data.patterns.length > 0)
  for (const p of data.patterns) {
    assert.match(p.flags, /^[si]*$/, p.kind)
    assert.doesNotThrow(() => new RegExp(p.pattern, p.flags + 'gu'), p.kind)
    assert.doesNotThrow(() => new RegExp(p.pattern, p.flags + 'g'), p.kind)
  }
})

test('replacements use only $1-style group references and the marker of their own kind', () => {
  for (const p of data.patterns) {
    if (p.replacement === undefined) continue
    assert.ok(p.replacement.includes(data.marker.replace('{kind}', p.kind)), p.kind)
    assert.doesNotMatch(p.replacement.replace(/\$\d/g, ''), /\$|\\/, p.kind)
  }
})

test('JavaScript redaction gives Python\'s output on the shared cases', () => {
  assert.ok(golden.cases.length > 20)
  for (const c of golden.cases) {
    const text = c.pieces.join('')
    assert.equal(redact(text), c.want, JSON.stringify(text))
  }
})

test('an unterminated private key block is masked to the end of the text', () => {
  // (?![\s\S]) stands in for Python's \Z; check it really means "end of text" in JavaScript.
  const begin = ['-----BEGIN ', 'PRIVATE', ' KEY-----'].join('')
  assert.equal(redact('a\n' + begin + '\nxyz\nmore'), 'a\n[redacted:private-key]')
})
