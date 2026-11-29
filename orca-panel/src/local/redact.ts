// Masks secrets in every string the local source answers, as orca_board/redact.py does for the server
// (on by default there, always on here). The patterns are orca_board/redact.json, written so that Python's
// re and JavaScript's RegExp read them alike; JavaScript needs the u flag for that (\s, \b and classes as
// code points, strict escapes) and g to replace every match, as re.sub does.
import type { RedactData } from './data.ts'

export type Redactor = (text: string) => string

export function compileRedact(data: RedactData): Redactor {
  const rules = data.patterns.map((p) => ({
    rx: new RegExp(p.pattern, p.flags + 'gu'),
    repl: p.replacement ?? data.marker.replace('{kind}', p.kind)
  }))
  return (text: string) => {
    if (typeof text !== 'string' || !text) return text
    for (const r of rules) text = text.replace(r.rx, r.repl)
    return text
  }
}

/** A copy of a JSON-able value with `redact` applied to every string value (object keys are kept). */
export function scrub(value: unknown, redact: Redactor): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((v) => scrub(v, redact))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v, redact)
    return out
  }
  return value
}
