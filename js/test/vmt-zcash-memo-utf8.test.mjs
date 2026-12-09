import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as zcash from '../src/zcash.js';

function b64u(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

test('vmt_zcash_memo_utf8: 512B boundary, 513B multi-byte UTF-8 memo_too_large, and non-canonical base64url refusal', () => {
  const exact512Utf8 = Buffer.concat([Buffer.alloc(508, 0x61), Buffer.from('€a', 'utf8')]); // 508 + 3 + 1 = 512
  assert.equal(exact512Utf8.length, 512);
  assert.throws(() => zcash.decodeValunZcashMemo(b64u(exact512Utf8)), e => e.code === 'invalid_memo');

  const over513Utf8 = Buffer.concat([Buffer.alloc(510, 0x61), Buffer.from('€', 'utf8')]); // 510 + 3 = 513 crossing 512
  assert.equal(over513Utf8.length, 513);
  assert.throws(() => zcash.decodeValunZcashMemo(b64u(over513Utf8)), e => e.code === 'memo_too_large');

  const valid = zcash.encodeValunZcashMemo({
    ref_id: 'vtab_aabbccdd11223344', amount_zatoshi: 100_000,
    commitment_sha256: 'a'.repeat(64),
  });
  assert.ok(valid.byte_length <= 512);
  assert.equal(zcash.decodeValunZcashMemo(valid.memo_base64url).amount_zatoshi, 100_000);
  assert.throws(() => zcash.decodeValunZcashMemo(`${valid.memo_base64url}=`), e => e.code === 'invalid_memo');
  assert.throws(() => zcash.decodeValunZcashMemo('AB'), e => e.code === 'invalid_memo'); // non-canonical trailing bits
});
