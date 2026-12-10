import assert from 'node:assert/strict';
import {test} from 'node:test';

import {parseBountyComment} from '../src/gh.js';

const BILL = 'vb_0123456789abcdef';

test('non-string refuses as not_text', () => {
  assert.equal(parseBountyComment(null).code, 'not_text');
  assert.equal(parseBountyComment(42).code, 'not_text');
});

test('too long refuses', () => {
  const text = '## Bounty bill for `o/r#1`\n' + 'x'.repeat(65536);
  assert.equal(parseBountyComment(text).code, 'too_long');
});

test('plain comment is not_valun_comment', () => {
  const r = parseBountyComment(`nice work, see ${BILL}`);
  assert.equal(r.code, 'not_valun_comment');
  assert.equal(r.kind, null);
});

test('minimal bill round-trips', () => {
  const r = parseBountyComment(`## Bounty bill for \`own-er/re.po#42\`\n\nbill \`${BILL}\`\n`);
  assert.deepEqual(r, {ok: true, code: null, kind: 'bounty_bill', bill_id: BILL,
    deal_id: null, counter_id: null, repo: 'own-er/re.po', issue: 42});
});

test('two different bill ids are ambiguous', () => {
  const r = parseBountyComment(`## Bounty bill for \`o/r#1\`\n\n\`${BILL}\` and \`vb_fedcba9876543210\`\n`);
  assert.equal(r.code, 'ambiguous');
  assert.equal(r.ok, false);
});

test('uppercase/short/long hex are malformed', () => {
  for (const bad of ['vb_0123456789ABCDEF', 'vb_0123', 'vb_0123456789abcdef99']) {
    assert.equal(parseBountyComment(`## Bounty bill for \`o/r#1\`\n\n\`${bad}\`\n`).code, 'malformed', bad);
  }
});

test('template placeholders are not malformed', () => {
  const r = parseBountyComment('## Valun PR gate: bond requested\n\n```\nValun-Bond: vd_<16 hex digits>\n```\n');
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'pr_gate');
  assert.equal(r.deal_id, null);
});

test('claim payout takes first deal id', () => {
  const text = '## Valun bounty payout for `o/r#9`: offered\n\n'
    + '**Funded by:** deal `vd_aaaaaaaaaaaaaaaa`\n**Payout deal:** `vd_bbbbbbbbbbbbbbbb`\n';
  const r = parseBountyComment(text);
  assert.equal(r.ok, true);
  assert.equal(r.deal_id, 'vd_aaaaaaaaaaaaaaaa');
  assert.equal(r.repo, 'o/r');
  assert.equal(r.issue, 9);
});

test('two kind heads refuse as ambiguous', () => {
  const r = parseBountyComment(
    '## Bounty bill for `o/r#1`\n\nbill `vb_0123456789abcdef`\n\n## Valun PR gate: bond requested\n');
  assert.equal(r.code, 'ambiguous');
  assert.equal(r.ok, false);
  assert.equal(r.kind, null);
});

test('malformed lookalike beside a valid id refuses', () => {
  const r = parseBountyComment(
    '## Bounty bill for `o/r#1`\n\nbill `vb_0123456789abcdef` (typo copy: `vb_0123456789ABCDEF`)\n');
  assert.equal(r.code, 'malformed');
});

test('glued prefix is not an id', () => {
  const r = parseBountyComment('## Bounty bill for `o/r#1`\n\nref `xvb_0123456789abcdef`\n');
  assert.equal(r.bill_id, null);
  assert.equal(r.code, 'malformed');
});

test('same head twice is one kind', () => {
  const r = parseBountyComment(
    '## Bounty bill for `o/r#1`\n\nbill `vb_0123456789abcdef`\n\nsee also ## Bounty bill for `o/r#1` above\n');
  assert.equal(r.ok, true);
  assert.equal(r.bill_id, BILL);
});
