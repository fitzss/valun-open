// Offline zero-dependency BOLT11 invoice decoder and lightning settlement verifier.
import {bytesToHex, hexToBytes} from './bytes.js';
import {canonical, sha256Hex} from './protocol.js';

export const LIGHTNING_RAIL = 'lightning';
export const LIGHTNING_VERIFY_PROTOCOL = 'valun-lightning-verify/1';

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const HASH_RE = /^[0-9a-f]{64}$/;
const REF_RE = /^[a-z0-9][a-z0-9_.:-]{2,63}$/i;
const NETWORKS = [['lnbcrt', 'regtest'], ['lntb', 'testnet'], ['lnbc', 'mainnet']];
const TAGS = {1: 'p', 2: 'f', 3: 'r', 5: '9', 6: 'x', 13: 'd', 19: 's', 23: 'n', 24: 'h', 25: 'c'};
const SIGNATURE_WORDS = 104;

export class Bolt11Error extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'Bolt11Error';
    this.code = code;
  }
}

function polymod(values) {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= BECH32_GEN[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const out = [];
  for (const ch of hrp) out.push(ch.codePointAt(0) >>> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.codePointAt(0) & 31);
  return out;
}

export function bech32Decode(text) {
  if (typeof text !== 'string' || !text) throw new Bolt11Error('invalid_bech32', 'invoice must be a non-empty string');
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 33 || c > 126) throw new Bolt11Error('invalid_bech32', 'invoice contains a character outside printable ASCII');
  }
  if (text.toLowerCase() !== text && text.toUpperCase() !== text) {
    throw new Bolt11Error('mixed_case', 'invoice mixes upper and lower case');
  }
  text = text.toLowerCase();
  const pos = text.lastIndexOf('1');
  if (pos < 1 || pos + 7 > text.length) {
    throw new Bolt11Error('invalid_bech32', 'invoice has no Bech32 separator or checksum');
  }
  const hrp = text.slice(0, pos);
  const data = text.slice(pos + 1);
  const values = [];
  for (const ch of data) {
    const idx = BECH32_CHARSET.indexOf(ch);
    if (idx < 0) throw new Bolt11Error('invalid_bech32', 'invoice contains a character outside the Bech32 alphabet');
    values.push(idx);
  }
  if (polymod([...hrpExpand(hrp), ...values]) !== 1) {
    throw new Bolt11Error('bad_checksum', 'invoice Bech32 checksum does not verify');
  }
  return [hrp, values.slice(0, -6)];
}

function convertbits(data, frombits, tobits, pad = true) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << tobits) - 1;
  const maxAcc = (1 << (frombits + tobits - 1)) - 1;
  for (const value of data) {
    if (value < 0 || (value >>> frombits)) return null;
    acc = ((acc << frombits) | value) & maxAcc;
    bits += frombits;
    while (bits >= tobits) {
      bits -= tobits;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits) ret.push((acc << (tobits - bits)) & maxv);
  } else if (bits >= frombits || ((acc << (tobits - bits)) & maxv)) {
    return null;
  }
  return ret;
}

function parseAmount(digits, multiplier) {
  if (digits === '') {
    if (multiplier === '') return null;
    throw new Bolt11Error('invalid_amount', 'invoice has a multiplier without a number');
  }
  if (digits.length > 1 && digits.startsWith('0')) throw new Bolt11Error('invalid_amount', 'invoice amount has a leading zero');
  const value = Number(digits);
  if (!Number.isSafeInteger(value)) throw new Bolt11Error('invalid_amount', 'invoice amount is too large');
  if (multiplier === '') return value * 100_000_000_000;
  if (multiplier === 'm') return value * 100_000_000;
  if (multiplier === 'u') return value * 100_000;
  if (multiplier === 'n') return value * 100;
  if (multiplier === 'p') {
    if (value % 10 !== 0) throw new Bolt11Error('invalid_amount', 'invoice amount in pico-BTC is not a whole millisatoshi');
    return value / 10;
  }
  throw new Bolt11Error('invalid_amount', 'invoice amount has an unknown multiplier');
}

function parseHrp(hrp) {
  for (const [prefix, network] of NETWORKS) {
    if (hrp.startsWith(prefix)) {
      const rest = hrp.slice(prefix.length);
      const match = /^(\d*)([munp]?)$/.exec(rest);
      if (!match) throw new Bolt11Error('invalid_hrp', 'invoice HRP is not a lightning network and amount');
      return [network, parseAmount(match[1], match[2])];
    }
  }
  throw new Bolt11Error('invalid_hrp', 'invoice HRP is not lnbc, lntb or lnbcrt');
}

function taggedFields(words) {
  const fields = {};
  const seen = {};
  let i = 0;
  while (i < words.length) {
    if (i + 3 > words.length) throw new Bolt11Error('truncated_tag', 'tagged field header runs past the end of the data part');
    const tag = words[i];
    const length = (words[i + 1] << 5) | words[i + 2];
    i += 3;
    if (i + length > words.length) throw new Bolt11Error('truncated_tag', 'tagged field data runs past the end of the data part');
    const data = words.slice(i, i + length);
    i += length;
    const name = TAGS[tag];
    if (name === undefined) continue;
    if (Object.hasOwn(seen, name)) throw new Bolt11Error('duplicate_tag', `tagged field ${name} appears more than once`);
    seen[name] = true;
    fields[name] = data;
  }
  const p = fields.p;
  if (p === undefined) throw new Bolt11Error('missing_payment_hash', 'invoice has no p payment_hash field');
  if (p.length !== 52) throw new Bolt11Error('invalid_payment_hash', 'invoice p field must be 52 5-bit words (32 bytes)');
  const raw = convertbits(p, 5, 8, false);
  if (!raw || raw.length !== 32) throw new Bolt11Error('invalid_payment_hash', 'invoice p field is not 32 bytes');
  const payment_hash = bytesToHex(Uint8Array.from(raw));
  let expiry = null;
  if (fields.x !== undefined) {
    expiry = 0;
    for (const w of fields.x) expiry = (expiry << 5) | w;
    expiry = Number(expiry);
  }
  let description = null;
  if (fields.d !== undefined) {
    const decoded = convertbits(fields.d, 5, 8, false);
    if (decoded) description = Buffer.from(decoded).toString('utf8');
  }
  let description_hash = null;
  if (fields.h !== undefined) {
    const rawHash = convertbits(fields.h, 5, 8, false);
    if (rawHash && rawHash.length === 32) description_hash = bytesToHex(Uint8Array.from(rawHash));
  }
  let payment_secret = null;
  if (fields.s !== undefined) {
    const rawSecret = convertbits(fields.s, 5, 8, false);
    if (rawSecret && rawSecret.length === 32) payment_secret = bytesToHex(Uint8Array.from(rawSecret));
  }
  return {payment_hash, expiry, description, description_hash, payment_secret};
}

export function decodeBolt11(invoice) {
  const [hrp, words] = bech32Decode(invoice);
  const [network, amount_msat] = parseHrp(hrp);
  if (words.length < 7 + SIGNATURE_WORDS) throw new Bolt11Error('truncated', 'invoice data part is shorter than a timestamp and signature');
  let timestamp = 0;
  for (const w of words.slice(0, 7)) timestamp = timestamp * 32 + w;
  const body = words.slice(7, words.length - SIGNATURE_WORDS);
  const signature = convertbits(words.slice(words.length - SIGNATURE_WORDS), 5, 8, false);
  if (!signature || signature.length !== 65) throw new Bolt11Error('invalid_signature', 'invoice signature is not 65 bytes');
  const tagged = taggedFields(body);
  return {
    invoice: invoice.toLowerCase(), network, hrp, amount_msat, timestamp,
    expiry: tagged.expiry, payment_hash: tagged.payment_hash, description: tagged.description,
    description_hash: tagged.description_hash, payment_secret: tagged.payment_secret,
    signature: bytesToHex(Uint8Array.from(signature)),
  };
}

export function verifyBolt11Preimage(invoice, {preimage = null, payment_hash: paymentHash = null} = {}) {
  const decoded = decodeBolt11(invoice);
  if (preimage !== null) {
    if (typeof preimage !== 'string' || !HASH_RE.test(preimage)) throw new Bolt11Error('invalid_preimage', 'preimage must be 64 lowercase hex characters');
    if (sha256Hex(hexToBytes(preimage)) !== decoded.payment_hash) throw new Bolt11Error('preimage_mismatch', 'sha256(preimage) does not match the invoice payment_hash');
  }
  if (paymentHash !== null) {
    if (typeof paymentHash !== 'string' || !HASH_RE.test(paymentHash)) throw new Bolt11Error('invalid_payment_hash', 'payment_hash must be 64 lowercase hex characters');
    if (decoded.payment_hash !== paymentHash) throw new Bolt11Error('payment_hash_mismatch', 'invoice payment_hash does not match the supplied payment_hash');
  }
  return decoded;
}

export function verifyLightningSettlement(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Bolt11Error('invalid_verification_request', 'verification input must be a JSON object');
  const invoice = payload.bolt11;
  if (typeof invoice !== 'string' || !invoice) throw new Bolt11Error('invalid_bolt11', 'bolt11 must be a non-empty string');
  const preimage = payload.preimage;
  if (typeof preimage !== 'string' || !HASH_RE.test(preimage)) throw new Bolt11Error('invalid_preimage', 'preimage must be 64 lowercase hex characters');
  const decoded = decodeBolt11(invoice);
  const failures = [];
  if (sha256Hex(hexToBytes(preimage)) !== decoded.payment_hash) failures.push('preimage_mismatch');
  if (payload.payment_hash !== undefined && payload.payment_hash !== null) {
    if (typeof payload.payment_hash !== 'string' || !HASH_RE.test(payload.payment_hash)) throw new Bolt11Error('invalid_payment_hash', 'payment_hash must be 64 lowercase hex characters');
    if (payload.payment_hash !== decoded.payment_hash) failures.push('payment_hash_mismatch');
  }
  if (payload.sats !== undefined && payload.sats !== null) {
    if (!Number.isSafeInteger(payload.sats) || payload.sats <= 0) throw new Bolt11Error('invalid_amount', 'sats must be a positive integer');
    if (decoded.amount_msat === null) failures.push('amount_missing');
    else if (decoded.amount_msat !== payload.sats * 1000) failures.push('amount_mismatch');
  }
  const refId = payload.ref_id ?? null;
  if (refId !== null && (typeof refId !== 'string' || !REF_RE.test(refId))) throw new Bolt11Error('invalid_field', 'ref_id must be a valid Valun reference ID');
  const commitment = payload.commitment ?? null;
  if (commitment !== null && (typeof commitment !== 'string' || !HASH_RE.test(commitment))) throw new Bolt11Error('invalid_field', 'commitment must be 64 lowercase hex characters');
  const verified = failures.length === 0;
  const core = {
    protocol: LIGHTNING_VERIFY_PROTOCOL, rail: LIGHTNING_RAIL,
    status: verified ? 'verified' : 'verification_failed', settlement_verified: verified,
    network: decoded.network, amount_msat: decoded.amount_msat, payment_hash: decoded.payment_hash,
    preimage_sha256: sha256Hex(hexToBytes(preimage)), ref_id: refId, commitment, failures, tracker_mutated: false,
  };
  return {...core, verification_sha256: sha256Hex(canonical(core))};
}

export function verifySettlement(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Bolt11Error('invalid_verification_request', 'verification input must be a JSON object');
  const rail = payload.rail;
  if (rail === undefined || rail === null || rail === '' || rail === 'lightning') return verifyLightningSettlement(payload);
  throw new Bolt11Error('invalid_rail', 'rail must be lightning, zcash-shielded or zcash-testnet');
}
