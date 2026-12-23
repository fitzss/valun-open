"""Offline zero-dependency BOLT11 invoice decoder and lightning settlement verifier. Standard library only."""
import hashlib
import re

from ._engine_common import canonical, sha256

LIGHTNING_RAIL = 'lightning'
LIGHTNING_VERIFY_PROTOCOL = 'valun-lightning-verify/1'

BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
_BECH32_GEN = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
_HASH_RE = re.compile(r'^[0-9a-f]{64}$')
_REF_RE = re.compile(r'^[a-z0-9][a-z0-9_.:-]{2,63}$', re.I)

# HRP network prefixes; longest first so `lnbcrt` is not read as `lnbc` + `rt`.
_NETWORKS = (
    ('lnbcrt', 'regtest'),
    ('lntb', 'testnet'),
    ('lnbc', 'mainnet'),
)

# 5-bit tag type -> one-letter BOLT11 name.
_TAGS = {
    1: 'p',
    2: 'f',
    3: 'r',
    5: '9',
    6: 'x',
    13: 'd',
    19: 's',
    23: 'n',
    24: 'h',
    25: 'c',
}

# A BOLT11 signature is 65 bytes: 104 5-bit words at the very end of the data part.
_SIGNATURE_WORDS = 104


class Bolt11Error(ValueError):
    """A BOLT11 invoice or a lightning verification request that cannot be read."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _polymod(values):
    chk = 1
    for value in values:
        top = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ value
        for i in range(5):
            if (top >> i) & 1:
                chk ^= _BECH32_GEN[i]
    return chk


def _hrp_expand(hrp):
    return [ord(char) >> 5 for char in hrp] + [0] + [ord(char) & 31 for char in hrp]


def bech32_decode(text):
    """Decode a Bech32 string into (hrp, data words without the 6 checksum words)."""
    if not isinstance(text, str) or not text:
        raise Bolt11Error('invalid_bech32', 'invoice must be a non-empty string')
    if any(ord(char) < 33 or ord(char) > 126 for char in text):
        raise Bolt11Error('invalid_bech32', 'invoice contains a character outside printable ASCII')
    if text.lower() != text and text.upper() != text:
        raise Bolt11Error('mixed_case', 'invoice mixes upper and lower case')
    text = text.lower()
    pos = text.rfind('1')
    if pos < 1 or pos + 7 > len(text):
        raise Bolt11Error('invalid_bech32', 'invoice has no Bech32 separator or checksum')
    hrp = text[:pos]
    data = text[pos + 1:]
    for char in data:
        if char not in BECH32_CHARSET:
            raise Bolt11Error('invalid_bech32', 'invoice contains a character outside the Bech32 alphabet')
    values = [BECH32_CHARSET.index(char) for char in data]
    if _polymod(_hrp_expand(hrp) + values) != 1:
        raise Bolt11Error('bad_checksum', 'invoice Bech32 checksum does not verify')
    return hrp, values[:-6]


def _convertbits(data, frombits, tobits, pad=True):
    acc = 0
    bits = 0
    ret = []
    maxv = (1 << tobits) - 1
    max_acc = (1 << (frombits + tobits - 1)) - 1
    for value in data:
        if value < 0 or (value >> frombits):
            return None
        acc = ((acc << frombits) | value) & max_acc
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            ret.append((acc >> bits) & maxv)
    if pad:
        if bits:
            ret.append((acc << (tobits - bits)) & maxv)
    elif bits >= frombits or ((acc << (tobits - bits)) & maxv):
        return None
    return ret


def _parse_amount(digits, multiplier):
    if digits == '':
        return None if multiplier == '' else _bad_amount()
    if len(digits) > 1 and digits.startswith('0'):
        raise Bolt11Error('invalid_amount', 'invoice amount has a leading zero')
    value = int(digits)
    if multiplier == '':
        return value * 100_000_000_000  # BTC -> msat
    if multiplier == 'm':
        return value * 100_000_000
    if multiplier == 'u':
        return value * 100_000
    if multiplier == 'n':
        return value * 100
    if multiplier == 'p':
        if value % 10 != 0:
            raise Bolt11Error('invalid_amount', 'invoice amount in pico-BTC is not a whole millisatoshi')
        return value // 10
    raise Bolt11Error('invalid_amount', 'invoice amount has an unknown multiplier')


def _bad_amount():
    raise Bolt11Error('invalid_amount', 'invoice has a multiplier without a number')


def _parse_hrp(hrp):
    for prefix, network in _NETWORKS:
        if hrp.startswith(prefix):
            rest = hrp[len(prefix):]
            match = re.fullmatch(r'(\d*)([munp]?)', rest)
            if not match:
                raise Bolt11Error('invalid_hrp', 'invoice HRP is not a lightning network and amount')
            return network, _parse_amount(match.group(1), match.group(2))
    raise Bolt11Error('invalid_hrp', 'invoice HRP is not lnbc, lntb or lnbcrt')


def _tagged_fields(words):
    fields = {}
    seen = {}
    i = 0
    while i < len(words):
        if i + 3 > len(words):
            raise Bolt11Error('truncated_tag', 'tagged field header runs past the end of the data part')
        tag = words[i]
        length = (words[i + 1] << 5) | words[i + 2]
        i += 3
        if i + length > len(words):
            raise Bolt11Error('truncated_tag', 'tagged field data runs past the end of the data part')
        data = words[i:i + length]
        i += length
        name = _TAGS.get(tag)
        if name is None:
            continue
        if name in seen:
            raise Bolt11Error('duplicate_tag', 'tagged field %s appears more than once' % name)
        seen[name] = data
        fields[name] = data
    p = fields.get('p')
    if p is None:
        raise Bolt11Error('missing_payment_hash', 'invoice has no p payment_hash field')
    if len(p) != 52:
        raise Bolt11Error('invalid_payment_hash', 'invoice p field must be 52 5-bit words (32 bytes)')
    raw = _convertbits(p, 5, 8, False)
    if raw is None or len(raw) != 32:
        raise Bolt11Error('invalid_payment_hash', 'invoice p field is not 32 bytes')
    payment_hash = bytes(raw).hex()
    expiry = None
    if 'x' in fields:
        expiry = 0
        for word in fields['x']:
            expiry = (expiry << 5) | word
    description = None
    if 'd' in fields:
        decoded = _convertbits(fields['d'], 5, 8, False)
        if decoded is not None:
            description = bytes(decoded).decode('utf-8', 'replace')
    description_hash = None
    if 'h' in fields:
        raw_hash = _convertbits(fields['h'], 5, 8, False)
        if raw_hash is not None and len(raw_hash) == 32:
            description_hash = bytes(raw_hash).hex()
    payment_secret = None
    if 's' in fields:
        raw_secret = _convertbits(fields['s'], 5, 8, False)
        if raw_secret is not None and len(raw_secret) == 32:
            payment_secret = bytes(raw_secret).hex()
    return payment_hash, expiry, description, description_hash, payment_secret


def decode_bolt11(invoice):
    """Decode and verify a BOLT11 invoice without any dependencies."""
    hrp, words = bech32_decode(invoice)
    network, amount_msat = _parse_hrp(hrp)
    if len(words) < 7 + _SIGNATURE_WORDS:
        raise Bolt11Error('truncated', 'invoice data part is shorter than a timestamp and signature')
    timestamp = 0
    for word in words[:7]:
        timestamp = (timestamp << 5) | word
    body = words[7:-_SIGNATURE_WORDS]
    signature_words = words[-_SIGNATURE_WORDS:]
    signature = _convertbits(signature_words, 5, 8, False)
    if signature is None or len(signature) != 65:
        raise Bolt11Error('invalid_signature', 'invoice signature is not 65 bytes')
    payment_hash, expiry, description, description_hash, payment_secret = _tagged_fields(body)
    return {
        'invoice': invoice.lower(),
        'network': network,
        'hrp': hrp,
        'amount_msat': amount_msat,
        'timestamp': timestamp,
        'expiry': expiry,
        'payment_hash': payment_hash,
        'description': description,
        'description_hash': description_hash,
        'payment_secret': payment_secret,
        'signature': bytes(signature).hex(),
    }


def verify_bolt11_preimage(invoice, preimage=None, payment_hash=None):
    """Decode an invoice and check it against a preimage and/or payment_hash. Raises Bolt11Error."""
    decoded = decode_bolt11(invoice)
    if preimage is not None:
        if not isinstance(preimage, str) or not _HASH_RE.match(preimage):
            raise Bolt11Error('invalid_preimage', 'preimage must be 64 lowercase hex characters')
        if sha256(bytes.fromhex(preimage)) != decoded['payment_hash']:
            raise Bolt11Error('preimage_mismatch', 'sha256(preimage) does not match the invoice payment_hash')
    if payment_hash is not None:
        if not isinstance(payment_hash, str) or not _HASH_RE.match(payment_hash):
            raise Bolt11Error('invalid_payment_hash', 'payment_hash must be 64 lowercase hex characters')
        if decoded['payment_hash'] != payment_hash:
            raise Bolt11Error('payment_hash_mismatch', 'invoice payment_hash does not match the supplied payment_hash')
    return decoded


def verify_lightning_settlement(payload):
    """Verify a lightning settlement offline and return a deterministic receipt."""
    if not isinstance(payload, dict):
        raise Bolt11Error('invalid_verification_request', 'verification input must be a JSON object')
    invoice = payload.get('bolt11')
    if not isinstance(invoice, str) or not invoice:
        raise Bolt11Error('invalid_bolt11', 'bolt11 must be a non-empty string')
    preimage = payload.get('preimage')
    if not isinstance(preimage, str) or not _HASH_RE.match(preimage):
        raise Bolt11Error('invalid_preimage', 'preimage must be 64 lowercase hex characters')
    decoded = decode_bolt11(invoice)
    failures = []
    if sha256(bytes.fromhex(preimage)) != decoded['payment_hash']:
        failures.append('preimage_mismatch')
    expected_hash = payload.get('payment_hash')
    if expected_hash is not None:
        if not isinstance(expected_hash, str) or not _HASH_RE.match(expected_hash):
            raise Bolt11Error('invalid_payment_hash', 'payment_hash must be 64 lowercase hex characters')
        if expected_hash != decoded['payment_hash']:
            failures.append('payment_hash_mismatch')
    sats = payload.get('sats')
    if sats is not None:
        if isinstance(sats, bool) or not isinstance(sats, int) or sats <= 0:
            raise Bolt11Error('invalid_amount', 'sats must be a positive integer')
        if decoded['amount_msat'] is None:
            failures.append('amount_missing')
        elif decoded['amount_msat'] != sats * 1000:
            failures.append('amount_mismatch')
    ref_id = payload.get('ref_id')
    if ref_id is not None and (not isinstance(ref_id, str) or not _REF_RE.match(ref_id)):
        raise Bolt11Error('invalid_field', 'ref_id must be a valid Valun reference ID')
    commitment = payload.get('commitment')
    if commitment is not None and (not isinstance(commitment, str) or not _HASH_RE.match(commitment)):
        raise Bolt11Error('invalid_field', 'commitment must be 64 lowercase hex characters')
    verified = not failures
    core = {
        'protocol': LIGHTNING_VERIFY_PROTOCOL,
        'rail': LIGHTNING_RAIL,
        'status': 'verified' if verified else 'verification_failed',
        'settlement_verified': verified,
        'network': decoded['network'],
        'amount_msat': decoded['amount_msat'],
        'payment_hash': decoded['payment_hash'],
        'preimage_sha256': sha256(bytes.fromhex(preimage)),
        'ref_id': ref_id,
        'commitment': commitment,
        'failures': failures,
        'tracker_mutated': False,
    }
    return dict(core, verification_sha256=sha256(canonical(core)))


def verify_settlement(payload):
    """Route a settlement verification request by its rail (lightning or zcash)."""
    if not isinstance(payload, dict):
        raise Bolt11Error('invalid_verification_request', 'verification input must be a JSON object')
    rail = payload.get('rail')
    if rail in ('zcash-shielded', 'zcash-testnet'):
        from . import zcash
        return zcash.verify_zcash_shielded_settlement(payload)
    if rail in (None, '', 'lightning'):
        return verify_lightning_settlement(payload)
    raise Bolt11Error('invalid_rail', 'rail must be lightning, zcash-shielded or zcash-testnet')
