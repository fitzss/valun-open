// parse_bounty_comment, JavaScript side: the same vectors as python/tests/test_gh_parse_bounty_comment.py.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { parseBountyComment } from '../src/gh.js'

const vectors = JSON.parse(readFileSync(new URL('../../spec/vectors/bounty-comments.json', import.meta.url), 'utf8'))

for (const c of vectors.cases) {
  test(`vector: ${c.name}`, () => {
    const got = parseBountyComment(c.text)
    for (const [key, want] of Object.entries(c.expect)) {
      assert.deepEqual(got[key], want, `${c.name}: ${key} == ${JSON.stringify(got[key])}, expected ${JSON.stringify(want)}`)
    }
  })
}

test('a non-string body is refused, not coerced', () => {
  for (const value of [undefined, null, 0, {}, ['## Valun PR gate: exempt']]) {
    assert.equal(parseBountyComment(value).code, 'not_text')
  }
})

test('a body at COMMENT_MAX is read, one over is refused', () => {
  const head = '## Valun PR gate: exempt\n'
  const at = head + 'x'.repeat(65_536 - head.length)
  assert.equal(parseBountyComment(at).ok, true)
  assert.equal(parseBountyComment(at + 'x').code, 'too_long')
})
