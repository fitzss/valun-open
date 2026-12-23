// Offline zero-dependency BOLT11 decoder and lightning settlement verifier (Python twin: python/tests/test_bolt11.py).
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';

import {Bolt11Error, decodeBolt11, verifyLightningSettlement, verifySettlement} from '../src/bolt11.js';
import {hexToBytes, bytesToHex} from '../src/bytes.js';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const SPEC_INVOICE = 'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypq'
  + 'dq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz'
  + '5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp';
const SPEC_HASH = '0001020304050607080900010203040506070809000102030405060708090102';

function polymod(values) {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function wordsOf(bytes, frombits, tobits, pad) {
  let acc = 0; let bits = 0; const ret = [];
  const maxv = (1 << tobits) - 1; const maxAcc = (1 << (frombits + tobits - 1)) - 1;
  for (const value of bytes) {
    acc = ((acc << frombits) | value) & maxAcc;
    bits += frombits;
    while (bits >= tobits) { bits -= tobits; ret.push((acc >>> bits) & maxv); }
  }
  if (pad && bits) ret.push((acc << (tobits - bits)) & maxv);
  return ret;
}

function bech32(hrp, words) {
  const exp = [];
  for (const c of hrp) exp.push(c.charCodeAt(0) >>> 5);
  exp.push(0);
  for (const c of hrp) exp.push(c.charCodeAt(0) & 31);
  const values = [...words, 0, 0, 0, 0, 0, 0];
  const poly = polymod([...exp, ...values]) ^ 1;
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((poly >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map(w => CHARSET[w]).join('')}`;
}

function makeInvoice({hrp = 'lnbc2500u', preimage = Buffer.alloc(32, 0), dropP = false, duplicateP = false, expiry = 3600} = {}) {
  const hash = createHash('sha256').update(preimage).digest();
  const pWords = wordsOf(hash, 8, 5, true);
  const ts = 1700000000;
  const words = [];
  for (let i = 0; i < 7; i++) words.push((ts >>> (5 * (6 - i))) & 31); // fits in 31 bits
  if (!dropP) words.push(1, (pWords.length >> 5) & 31, pWords.length & 31, ...pWords);
  if (duplicateP) words.push(1, (pWords.length >> 5) & 31, pWords.length & 31, ...pWords);
  const xWords = [];
  for (let v = expiry; v > 0; v = Math.floor(v / 32)) xWords.unshift(v % 32);
  words.push(6, (xWords.length >> 5) & 31, xWords.length & 31, ...xWords);
  words.push(...new Array(104).fill(0));
  return {invoice: bech32(hrp, words), paymentHash: hash.toString('hex'), preimage};
}

test('BOLT11 spec example decodes (network, amount, p hash, timestamp, expiry, description)', () => {
  const inv = decodeBolt11(SPEC_INVOICE);
  assert.equal(inv.network, 'mainnet');
  assert.equal(inv.amount_msat, 250_000_000);
  assert.equal(inv.payment_hash, SPEC_HASH);
  assert.equal(inv.timestamp, 1496314658);
  assert.equal(inv.expiry, 60);
  assert.equal(inv.description, '1 cup coffee');
});

test('networks and amount multipliers', () => {
  for (const [hrp, network, msat] of [
    ['lnbc1', 'mainnet', 100_000_000_000], ['lnbc2500u', 'mainnet', 250_000_000],
    ['lntb10m', 'testnet', 1_000_000_000], ['lnbcrt5n', 'regtest', 500], ['lnbc10p', 'mainnet', 1],
  ]) {
    const inv = decodeBolt11(makeInvoice({hrp}).invoice);
    assert.equal(inv.network, network, hrp);
    assert.equal(inv.amount_msat, msat, hrp);
  }
});

test('fails closed on checksum, mixed case, bad alphabet, bad hrp, missing/duplicate p tag', () => {
  const {invoice} = makeInvoice();
  assert.throws(() => decodeBolt11(invoice.slice(0, -1) + (invoice.endsWith('q') ? 'p' : 'q')), Bolt11Error);
  assert.throws(() => decodeBolt11(invoice.slice(0, 10).toUpperCase() + invoice.slice(10)), /mixes upper/);
  assert.throws(() => decodeBolt11(makeInvoice({hrp: 'lnbc1p'}).invoice), /pico-BTC/);
  assert.throws(() => decodeBolt11(makeInvoice({dropP: true}).invoice), /no p payment_hash/);
  assert.throws(() => decodeBolt11(makeInvoice({duplicateP: true}).invoice), /more than once/);
  assert.equal(decodeBolt11(invoice.toUpperCase()).network, 'mainnet');
});

test('lightning settlement verifies preimage, sats, ref_id and commitment deterministically', () => {
  const {invoice, paymentHash, preimage} = makeInvoice();
  const payload = {bolt11: invoice, preimage: preimage.toString('hex'), sats: 250_000, ref_id: 'ref-123', commitment: 'aa'.repeat(32)};
  const res = verifyLightningSettlement(payload);
  assert.equal(res.status, 'verified');
  assert.equal(res.settlement_verified, true);
  assert.equal(res.network, 'mainnet');
  assert.equal(res.amount_msat, 250_000_000);
  assert.equal(res.payment_hash, paymentHash);
  assert.equal(res.preimage_sha256, paymentHash);
  assert.equal(res.ref_id, 'ref-123');
  assert.equal(res.commitment, 'aa'.repeat(32));
  assert.deepEqual(res.failures, []);
  assert.deepEqual(verifyLightningSettlement({...payload}), res);
  assert.equal(res.verification_sha256.length, 64);
  assert.equal(verifySettlement({...payload, rail: 'lightning'}).settlement_verified, true);
});

test('lightning settlement fails closed on wrong preimage, wrong sats or missing amount', () => {
  const {invoice, paymentHash, preimage} = makeInvoice();
  const base = {bolt11: invoice, preimage: preimage.toString('hex'), sats: 250_000};
  assert.deepEqual(verifyLightningSettlement({...base, preimage: Buffer.alloc(32, 1).toString('hex')}).failures, ['preimage_mismatch']);
  assert.deepEqual(verifyLightningSettlement({...base, sats: 1}).failures, ['amount_mismatch']);
  const amountless = makeInvoice({hrp: 'lnbc', preimage});
  assert.deepEqual(verifyLightningSettlement({bolt11: amountless.invoice, preimage: preimage.toString('hex'), sats: 1}).failures, ['amount_missing']);
  assert.throws(() => verifyLightningSettlement({...base, preimage: 'zz'}), Bolt11Error);
  assert.throws(() => verifyLightningSettlement({...base, sats: 0}), Bolt11Error);
  assert.throws(() => verifyLightningSettlement({bolt11: 'garbage', preimage: preimage.toString('hex')}), Bolt11Error);
  assert.equal(paymentHash, bytesToHex(hexToBytes(paymentHash)));
});
