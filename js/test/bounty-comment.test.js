/** Drop 2 #3: parseBountyComment — offline GitHub bounty/award markdown parser. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

import {parseBountyComment} from '../src/gh.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const VECTORS = JSON.parse(readFileSync(join(ROOT, 'spec', 'vectors', 'bounty-comment.json'), 'utf-8'));
const WAVE33 = JSON.parse(readFileSync(join(ROOT, 'spec', 'vectors', 'wave33.json'), 'utf-8'));

test('vectors', () => {
  for (const c of VECTORS.cases) {
    const result = parseBountyComment(c.args.text);
    const expected = c.expect;
    for (const key of ['ok', 'code', 'kind', 'bill_id', 'deal_id', 'counter_id', 'repo', 'issue']) {
      assert.deepEqual(result[key], expected[key], c.name + ': ' + key);
    }
  }
});

test('round-trip bounty bill', () => {
  const c = WAVE33.cases.find(x => x.kind === 'bounty_markdown');
  const result = parseBountyComment(c.expect.markdown);
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'bounty_bill');
  assert.ok(result.bill_id !== null);
  assert.ok(result.repo !== null);
  assert.ok(result.issue !== null);
});

test('round-trip award receipt', () => {
  const c = WAVE33.cases.find(x => x.kind === 'award_markdown');
  const result = parseBountyComment(c.expect.markdown);
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'award_receipt');
  assert.ok(result.bill_id !== null);
  assert.ok(result.deal_id !== null);
});

test('round-trip pr gate', () => {
  const c = WAVE33.cases.find(x => x.kind === 'gate_markdown');
  const result = parseBountyComment(c.expect.markdown);
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'pr_gate');
});

test('not_text types', () => {
  for (const val of [42, null, [], {}, true]) {
    const result = parseBountyComment(val);
    assert.equal(result.code, 'not_text');
    assert.equal(result.ok, false);
  }
});

test('too_long', () => {
  const result = parseBountyComment('x'.repeat(70000));
  assert.equal(result.code, 'too_long');
  assert.equal(result.ok, false);
});

test('exactly COMMENT_MAX', () => {
  const heading = '## Valun PR gate: no bond needed\n';
  const text = heading + 'x'.repeat(65536 - heading.length);
  const result = parseBountyComment(text);
  assert.notEqual(result.code, 'too_long');
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'pr_gate');
});
