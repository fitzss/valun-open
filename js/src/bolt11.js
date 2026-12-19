// Zero-dependency offline BOLT11 (Bech32) payment_hash decoder & verifier (issue #75).
// Mirrors python/src/valun/bolt11.py.

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const CONST = 1;
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const HEX64 = /^[0-9a-f]{64}$/;
const NETWORK_PREFIXES = ['lnbcrt', 'lntb', 'lnbc'];
const MULTIPLIERS = {m: 100000000, u: 100000, n: 100, p: 1};
const P_TAG = 1;
const P_WORDS = 52;
const SIG_WORDS = 130;
const TS_MIN = 1577650000;
const TS_MAX = 7258118400;

import {sha256Hex} from './protocol.js';
import {hexToBytes} from './bytes.js';

export class Bolt11Error extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'Bolt11Error';
    this.code = code;
  }
}

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk = (chk ^ GEN[i]) >>> 0;
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}

function bech32Decode(s) {
  if (typeof s !== 'string' || s.length < 18 || s.length > 1023) return null;
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
  const lower = s.toLowerCase();
  const pos = lower.lastIndexOf('1');
  if (pos < 1 || pos + 7 > lower.length) return null;
  const hrp = lower.slice(0, pos);
  const dataPart = lower.slice(pos + 1);
  const data = [];
  for (const ch of dataPart) {
    const idx = CHARSET.indexOf(ch);
    if (idx < 0) return null;
    data.push(idx);
  }
  if (polymod([...hrpExpand(hrp), ...data]) !== CONST) return null;
  return [hrp, data.slice(0, data.length - 6)];
}

function amountMsat(hrp) {
  if (hrp.length < 5) return null;
  const last = hrp[hrp.length - 1];
  const isDigit = c => c >= '0' && c <= '9';
  if (Object.prototype.hasOwnProperty.call(MULTIPLIERS, last)) {
    const digits = hrp.slice(4, -1);
    if (!digits || ![...digits].every(isDigit)) return null;
    const amt = parseInt(digits, 10);
    if (last === 'p') return amt % 10 === 0 ? Math.floor(amt / 10) : null;
    return amt * MULTIPLIERS[last];
  }
  if (isDigit(last)) {
    const digits = hrp.slice(4);
    if (!digits || ![...digits].every(isDigit)) return null;
    return parseInt(digits, 10) * 100000000000;
  }
  return null;
}

function networkOf(hrp) {
  for (const p of NETWORK_PREFIXES) if (hrp.startsWith(p)) return p;
  return null;
}

function parseFields(fields) {
  let paymentHash = null;
  let i = 0;
  while (i + 3 <= fields.length) {
    const tag = fields[i];
    if (tag === 0) break;
    const length = fields[i + 1] * 32 + fields[i + 2];
    if (i + 3 + length > fields.length) break;
    if (tag === P_TAG) {
      if (paymentHash !== null) throw new Bolt11Error('duplicate_p_tag', 'the p (payment_hash) tag appears more than once');
      if (length !== P_WORDS) throw new Bolt11Error('bad_p_tag_length', 'the p tag must be exactly 32 bytes (52 five-bit words)');
      let acc = 0, bits = 0;
      const out = new Uint8Array(32);
      let ob = 0;
      for (let k = 0; k < P_WORDS; k++) {
        acc = (acc << 5) | fields[i + 3 + k];
        bits += 5;
        if (bits >= 8) {
          bits -= 8;
          out[ob++] = (acc >> bits) & 0xff;
        }
      }
      paymentHash = [...out].map(x => x.toString(16).padStart(2, '0')).join('');
    }
    i += 3 + length;
  }
  return paymentHash;
}

export function decodeBolt11(invoice) {
  if (typeof invoice !== 'string') throw new Bolt11Error('invalid_invoice', 'invoice must be a string');
  const decoded = bech32Decode(invoice);
  if (decoded === null) throw new Bolt11Error('invalid_bech32', 'invalid Bech32 checksum, character set, or length');
  const [hrp, data5] = decoded;
  const network = networkOf(hrp);
  if (network === null) throw new Bolt11Error('unknown_network', `HRP ${JSON.stringify(hrp)} is not a Lightning network`);
  const amount = amountMsat(hrp);
  if (data5.length < SIG_WORDS) throw new Bolt11Error('too_short', 'invoice data is shorter than the 65-byte recovery signature');
  const prefix = data5.slice(0, data5.length - SIG_WORDS);
  for (const tsOffset of [7, 0]) {
    let timestamp = null;
    if (tsOffset) {
      if (prefix.length < 7) continue;
      let ts = 0;
      for (const w of prefix.slice(0, 7)) ts = (ts << 5) | w;
      if (ts < TS_MIN || ts > TS_MAX) continue;
      timestamp = ts;
    }
    const paymentHash = parseFields(prefix.slice(tsOffset));
    if (paymentHash !== null) {
      return {network, amount_msat: amount, timestamp, payment_hash: paymentHash};
    }
  }
  throw new Bolt11Error('missing_p_tag', 'the invoice has no p (payment_hash) tagged field');
}

function hexToBytesStrict(h) {
  try {
    return hexToBytes(h);
  } catch {
    throw new Bolt11Error('invalid_hex', 'preimage must be 64 lowercase hex characters');
  }
}

function utf8ToBytes(s) {
  return new TextEncoder().encode(s);
}

export function verifyBolt11Settlement(invoice, {preimage = null, payment_hash = null, sats = null, ref_id = null, commitment = null} = {}) {
  if (typeof invoice !== 'string') throw new Bolt11Error('invalid_invoice', 'invoice must be a string');
  if (preimage !== null && (typeof preimage !== 'string' || !HEX64.test(preimage))) throw new Bolt11Error('invalid_preimage', 'preimage must be 64 lowercase hex characters');
  if (payment_hash !== null && (typeof payment_hash !== 'string' || !HEX64.test(payment_hash))) throw new Bolt11Error('invalid_payment_hash', 'payment_hash must be 64 lowercase hex characters');
  if (sats !== null && (typeof sats !== 'number' || !Number.isSafeInteger(sats) || sats < 0)) throw new Bolt11Error('invalid_sats', 'sats must be a non-negative integer');
  if (ref_id !== null && typeof ref_id !== 'string') throw new Bolt11Error('invalid_ref_id', 'ref_id must be a string');
  if (commitment !== null && (typeof commitment !== 'string' || !HEX64.test(commitment))) throw new Bolt11Error('invalid_commitment', 'commitment must be 64 lowercase hex characters');
  let inv;
  try {
    inv = decodeBolt11(invoice);
  } catch (e) {
    if (e instanceof Bolt11Error) {
      const receipt = {rail: 'lightning', status: 'failed', settlement_verified: false, failures: [e.code], network: null,
        amount_msat: null, timestamp: null, payment_hash: null, sha256_preimage: null, ref_id, commitment};
      receipt.receipt_sha256 = sha256Hex(utf8ToBytes(JSON.stringify(receipt)));
      return receipt;
    }
    throw e;
  }
  const failures = [];
  const ph = inv.payment_hash;
  const shaPre = preimage === null ? null : sha256Hex(hexToBytesStrict(preimage));
  if (payment_hash !== null && payment_hash !== ph) failures.push('payment_hash_mismatch');
  if (preimage !== null && shaPre !== ph) failures.push('preimage_mismatch');
  if (sats !== null && inv.amount_msat !== null && inv.amount_msat !== sats * 1000) failures.push('amount_mismatch');
  const receipt = {rail: 'lightning', status: failures.length ? 'failed' : 'verified', settlement_verified: !failures.length,
    failures, network: inv.network, amount_msat: inv.amount_msat, timestamp: inv.timestamp,
    payment_hash: ph, sha256_preimage: shaPre, ref_id, commitment};
  receipt.receipt_sha256 = sha256Hex(utf8ToBytes(JSON.stringify(receipt)));
  return receipt;
}
