// BOLT11 / Bech32 p-tag payment_hash decoder & verifier (#75), the JavaScript twin of
// python/tests/test_bolt11.py: every answer of spec/vectors/bolt11.json is checked here, and
// the Python client is held to the same answers (the parity half runs from the Python test).
// Zero dependencies.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {decodeBolt11, verifyBolt11Settlement, Bolt11Error} from '../src/bolt11.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const VECTORS = JSON.parse(readFileSync(root + 'spec/vectors/bolt11.json', 'utf8'));
const KW = ['preimage', 'payment_hash', 'sats', 'ref_id', 'commitment'];
const args = c => { const o = {}; for (const k of KW) if (k in c) o[k] = c[k]; return o; };

test('every decode vector gives the recorded answer (or the recorded error code)', () => {
  for (const c of VECTORS.decode) {
    if (c.expect_error) {
      assert.throws(() => decodeBolt11(c.invoice), (e) => e instanceof Bolt11Error && e.code === c.expect_error, c.name);
    } else {
      assert.deepEqual(decodeBolt11(c.invoice), c.expect, c.name);
    }
  }
});

test('headline decodes: networks, amounts, timestamp, and the fail-closed codes', () => {
  const by = Object.fromEntries(VECTORS.decode.map(c => [c.name, c]));
  assert.equal(decodeBolt11(by.lnbc_2500u_with_timestamp.invoice).amount_msat, 250000000);
  assert.equal(decodeBolt11(by.lntb_10n.invoice).network, 'lntb');
  assert.equal(decodeBolt11(by.lnbcrt_11p.invoice).network, 'lnbcrt');
  assert.equal(decodeBolt11(by.lnbc_1_satoshi.invoice).amount_msat, 100000000000);
  assert.equal(decodeBolt11(by.no_timestamp.invoice).timestamp, null);
  assert.equal(by.bad_checksum.expect_error, 'invalid_bech32');
  assert.equal(by.unknown_network.expect_error, 'unknown_network');
  assert.equal(by.missing_p_tag.expect_error, 'missing_p_tag');
  assert.equal(by.duplicate_p_tag.expect_error, 'duplicate_p_tag');
  assert.equal(by.bad_p_tag_length.expect_error, 'bad_p_tag_length');
  assert.equal(by.too_short.expect_error, 'too_short');
});

test('every verify vector gives the recorded receipt (minus receipt_sha256) or error code', () => {
  for (const c of VECTORS.verify) {
    if (c.expect_error) {
      assert.throws(() => verifyBolt11Settlement(c.invoice, args(c)), (e) => e instanceof Bolt11Error && e.code === c.expect_error, c.name);
    } else {
      const r = verifyBolt11Settlement(c.invoice, args(c));
      assert.equal(typeof r.receipt_sha256, 'string');
      assert.equal(r.receipt_sha256.length, 64, c.name);
      const {receipt_sha256, ...rest} = r;
      assert.deepEqual(rest, c.expect, c.name);
    }
  }
});

test('headline verdicts: verified, and each mismatch is named', () => {
  const by = Object.fromEntries(VECTORS.verify.map(c => [c.name, c]));
  assert.equal(by.verified_preimage.expect.settlement_verified, true);
  assert.equal(by.verified_both_and_sats.expect.settlement_verified, true);
  assert.deepEqual(by.verified_both_and_sats.expect.failures, []);
  assert.deepEqual(by.preimage_mismatch.expect.failures, ['preimage_mismatch']);
  assert.deepEqual(by.payment_hash_mismatch.expect.failures, ['payment_hash_mismatch']);
  assert.deepEqual(by.amount_mismatch.expect.failures, ['amount_mismatch']);
  assert.deepEqual(by.preimage_and_payment_hash_mismatch.expect.failures, ['payment_hash_mismatch', 'preimage_mismatch']);
  assert.equal(by.invalid_preimage.expect_error, 'invalid_preimage');
  assert.equal(by.invalid_payment_hash.expect_error, 'invalid_payment_hash');
  assert.equal(by.invalid_sats.expect_error, 'invalid_sats');
  assert.equal(by.invalid_commitment.expect_error, 'invalid_commitment');
  assert.equal(by.invalid_ref_id.expect_error, 'invalid_ref_id');
});
