import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as zcash from '../src/zcash.js';
import {sha256} from '../src/engine_common.js';

const UA = zcash.encodeZip316UnifiedAddress('u', [{typecode: 0x03, bytes: new Uint8Array(43).fill(7)}]);
const COMMIT = sha256('vmt-zcash-zip321-tamper');
const VALID = zcash.buildZcashZip321Uri({
  address: UA, amount_zatoshi: 5_000_000, kind: 'tab_settlement',
  ref_id: 'vtab_aabbccdd11223344', commitment_sha256: COMMIT,
});

test('vmt_zcash_zip321_tamper: duplicate query keys, scientific notation, transparent t1/t3, and amount/memo mismatch', () => {
  assert.throws(() => zcash.parseZcashZip321Uri(`${VALID.zip321_uri}&amount=0.05`), e => e.code === 'invalid_zip321_uri');
  assert.throws(() => zcash.parseZcashZip321Uri(`${VALID.zip321_uri}&memo=${VALID.memo.memo_base64url}`), e => e.code === 'invalid_zip321_uri');
  assert.throws(() => zcash.parseZcashZip321Uri(`zcash:${UA}?amount=5e-2&memo=${VALID.memo.memo_base64url}`), e => e.code === 'invalid_amount');
  assert.throws(() => zcash.parseZcashZip321Uri(`zcash:${UA}?amount=1E2&memo=${VALID.memo.memo_base64url}`), e => e.code === 'invalid_amount');
  assert.throws(() => zcash.parseZcashZip321Uri(`zcash:t1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU?amount=0.05&memo=${VALID.memo.memo_base64url}`), e => e.code === 'transparent_address_refused');
  assert.throws(() => zcash.parseZcashZip321Uri(`zcash:t3Vz22vK5z2LcKEdg16Yv4FFneEL1zg9ojd?amount=0.05&memo=${VALID.memo.memo_base64url}`), e => e.code === 'transparent_address_refused');
  assert.throws(() => zcash.parseZcashZip321Uri(`zcash:${UA}?amount=0.06&memo=${VALID.memo.memo_base64url}`), e => e.code === 'amount_mismatch');
});
