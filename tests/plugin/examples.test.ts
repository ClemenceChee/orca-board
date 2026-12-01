// The plugin side of examples/ (tests/test_examples.py is the Python side): every block of
// examples/board-sources.txt is a Board sources setting the plugin accepts, and every .orcaboard
// example's baseUrl, when it has one, passes the relay's address rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { boardOrigin, MAX_SOURCES, parseSources } from '../../orca-panel/src/relay.ts'

const EXAMPLES = new URL('../../examples/', import.meta.url)
const read = (name: string) => readFileSync(new URL(name, EXAMPLES), 'utf8')

/** The blocks of board-sources.txt that hold entries; comment-only blocks are its header. */
function settingBlocks(): string[] {
  return read('board-sources.txt')
    .split(/\r?\n\s*\r?\n/)
    .filter((block) => block.split(/\r?\n/).some((line) => line.trim() && !line.trim().startsWith('#')))
}

test('every Board sources example parses with no refused entry', () => {
  const blocks = settingBlocks()
  assert.equal(blocks.length, 4)
  for (const block of blocks) {
    const entries = block.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'))
    const sources = parseSources(block)
    assert.equal(sources.length, entries.length, block)
    assert.ok(sources.length <= MAX_SOURCES)
    for (const source of sources) {
      assert.equal(source.error, undefined, `${source.label}: ${source.error}`)
      assert.ok(source.address, source.label)
    }
    assert.equal(new Set(sources.map((s) => s.label)).size, sources.length, 'labels are distinct')
  }
})

test('the first example is the plugin default', () => {
  const [first] = settingBlocks()
  const entries = first.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'))
  assert.deepEqual(entries, ['This desktop = local'])
  assert.deepEqual(parseSources(first).map((s) => s.kind), ['local'])
})

test('.orcaboard examples: only the keys the editor reads, and an allowed baseUrl', () => {
  const files = readdirSync(EXAMPLES).filter((name) => name.endsWith('.orcaboard'))
  assert.ok(files.length >= 2)
  for (const name of files) {
    const cfg = JSON.parse(read(name))
    for (const key of Object.keys(cfg)) assert.ok(['run', 'source', 'baseUrl'].includes(key), `${name}: ${key}`)
    if (cfg.baseUrl !== undefined) assert.ok(boardOrigin(cfg.baseUrl), `${name}: ${cfg.baseUrl}`)
  }
})
