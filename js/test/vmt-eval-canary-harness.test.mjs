import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as zcash from '../src/zcash.js';
import * as mt from '../src/microtask.js';

const VEC = JSON.parse(fs.readFileSync(new URL('../../spec/vectors/vmt-eval-canary-harness.json', import.meta.url), 'utf8'));

test('vmt_eval_canary_harness: replays golden ZIP-321 and microtask vectors identically', () => {
  const v = VEC.zip321_valid;
  const built = zcash.buildZcashZip321Uri(v);
  assert.equal(built.zip321_uri, v.expected_uri);
  assert.equal(built.memo.memo_sha256, v.expected_memo_sha256);
  const parsed = zcash.parseZcashZip321Uri(built.zip321_uri);
  assert.equal(parsed.amount_zatoshi, v.amount_zatoshi);
  for (const errCase of VEC.zip321_errors) {
    assert.throws(() => zcash.parseZcashZip321Uri(errCase.uri), e => e.code === errCase.expected_code);
  }
  const s = VEC.microtask_slop;
  const graded = mt.gradeMicrotaskSubmission({task_id: s.task_id, diff: s.diff, pr_body: s.pr_body});
  assert.equal(graded.slop_detected, s.expected_slop_detected);
  assert.equal(graded.grade_sha256, s.expected_grade_sha256);
});
