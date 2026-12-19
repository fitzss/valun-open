"""Zero-dependency offline BOLT11 (Bech32) payment_hash decoder & verifier (issue #75).

Implements the BOLT #11 / BIP-173 Bech32 subset needed to read a Lightning invoice's
embedded ``p`` tagged field (the 32-byte payment hash), with no third-party libraries.

The Bech32 checksum is validated (rejecting mixed case, invalid characters and bad
checksums); the HRP network prefix (``lnbc``/``lntb``/``lnbcrt``) and optional amount
multiplier (``m``/``u``/``n``/``p``) are parsed into exact integer millisatoshis; and
the 32-byte ``p`` payment hash is extracted. Per BOLT #11 each tagged field is
``type`` (5 bits) + ``data_length`` (10 bits, big-endian) + ``data`` (``data_length``
x 5 bits), the ``p`` field has ``data_length`` 52, and the 65-byte trailing
secp256k1 recovery signature is stripped before tagged-field parsing.

``decode_bolt11`` fails closed when the ``p`` tag is missing, duplicated, or not
exactly 32 bytes; ``verify_bolt11_settlement`` additionally requires
``sha256(preimage) == invoice.payment_hash``.
"""
import hashlib
import re

_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
_CONST = 1
_GEN = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
_HEX64 = re.compile(r'^[0-9a-f]{64}$')
_NETWORK_PREFIXES = ('lnbcrt', 'lntb', 'lnbc')
_MULTIPLIERS = {'m': 100000000, 'u': 100000, 'n': 100, 'p': 1}
_P_TAG = 1
_P_WORDS = 52
_SIG_WORDS = 130  # 65-byte secp256k1 recovery signature == 130 five-bit words
_TS_MIN = 1577650000   # 2000-01-01
_TS_MAX = 7258118400   # 2200-01-01


class Bolt11Error(ValueError):
    """Typed BOLT11 / Bech32 validation error (``code`` matches the JS client)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _polymod(values):
    chk = 1
    for v in values:
        b = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ v
        for i in range(5):
            if (b >> i) & 1:
                chk ^= _GEN[i]
    return chk & 0xFFFFFFFF


def _hrp_expand(hrp):
    return [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]


def _bech32_decode(s):
    if not isinstance(s, str) or len(s) < 18 or len(s) > 1023:
        return None
    if s != s.lower() and s != s.upper():
        return None
    lower = s.lower()
    pos = lower.rfind('1')
    if pos < 1 or pos + 7 > len(lower):
        return None
    hrp, data_part = lower[:pos], lower[pos + 1:]
    data = []
    for ch in data_part:
        idx = _CHARSET.find(ch)
        if idx < 0:
            return None
        data.append(idx)
    if _polymod(_hrp_expand(hrp) + data) != _CONST:
        return None
    return hrp, data[:-6]


def _amount_msat(hrp):
    if len(hrp) < 5:
        return None
    last = hrp[-1]
    if last in _MULTIPLIERS:
        digits = hrp[4:-1]
        if not digits or not digits.isascii() or not digits.isdigit():
            return None
        amt = int(digits)
        if last == 'p':
            return amt // 10 if amt % 10 == 0 else None
        return amt * _MULTIPLIERS[last]
    if last.isascii() and last.isdigit():
        digits = hrp[4:]
        if not digits or not digits.isascii() or not digits.isdigit():
            return None
        return int(digits) * 100000000000
    return None


def _network_of(hrp):
    for p in _NETWORK_PREFIXES:
        if hrp.startswith(p):
            return p
    return None


def _parse_fields(fields):
    """Scan BOLT #11 tagged fields; return the payment_hash hex or None."""
    payment_hash = None
    i = 0
    while i + 3 <= len(fields):
        tag = fields[i]
        if tag == 0:
            break
        length = fields[i + 1] * 32 + fields[i + 2]  # data_length is 10 bits, big-endian
        if i + 3 + length > len(fields):
            break
        if tag == _P_TAG:
            if payment_hash is not None:
                raise Bolt11Error('duplicate_p_tag', 'the p (payment_hash) tag appears more than once')
            if length != _P_WORDS:
                raise Bolt11Error('bad_p_tag_length', 'the p tag must be exactly 32 bytes (52 five-bit words)')
            acc = 0
            bits = 0
            out = bytearray()
            for k in range(_P_WORDS):
                acc = (acc << 5) | fields[i + 3 + k]
                bits += 5
                if bits >= 8:
                    bits -= 8
                    out.append((acc >> bits) & 0xFF)
            payment_hash = out.hex()
        i += 3 + length
    return payment_hash


def decode_bolt11(invoice):
    """Decode a BOLT11 invoice into {network, amount_msat, timestamp, payment_hash}.

    Raises ``Bolt11Error`` (fail closed) when the Bech32 checksum is invalid, the HRP
    is not a Lightning network, or the ``p`` tag is missing, duplicated, or not
    exactly 32 bytes (52 five-bit words, per BOLT #11).
    """
    if not isinstance(invoice, str):
        raise Bolt11Error('invalid_invoice', 'invoice must be a string')
    decoded = _bech32_decode(invoice)
    if decoded is None:
        raise Bolt11Error('invalid_bech32', 'invalid Bech32 checksum, character set, or length')
    hrp, data5 = decoded
    network = _network_of(hrp)
    if network is None:
        raise Bolt11Error('unknown_network', f'HRP {hrp!r} is not a Lightning network')
    amount_msat = _amount_msat(hrp)
    if len(data5) < _SIG_WORDS:
        raise Bolt11Error('too_short', 'invoice data is shorter than the 65-byte recovery signature')
    prefix = data5[:-_SIG_WORDS]  # strip the 65-byte (130 five-bit word) secp256k1 recovery signature
    for ts_offset in (7, 0):  # an invoice may carry a 35-bit (7 five-bit word) timestamp first
        timestamp = None
        if ts_offset:
            if len(prefix) < 7:
                continue
            ts = 0
            for w in prefix[:7]:
                ts = (ts << 5) | w
            if not (_TS_MIN <= ts <= _TS_MAX):
                continue
            timestamp = ts
        payment_hash = _parse_fields(prefix[ts_offset:])
        if payment_hash is not None:
            return {'network': network, 'amount_msat': amount_msat, 'timestamp': timestamp,
                    'payment_hash': payment_hash}
    raise Bolt11Error('missing_p_tag', 'the invoice has no p (payment_hash) tagged field')


def _hex_to_bytes(h):
    try:
        return bytes.fromhex(h)
    except (ValueError, TypeError):
        raise Bolt11Error('invalid_hex', 'preimage must be 64 lowercase hex characters') from None


def verify_bolt11_settlement(invoice, preimage=None, payment_hash=None, sats=None, ref_id=None, commitment=None):
    """Verify a Lightning settlement: the invoice's ``p`` hash must equal the supplied
    ``payment_hash`` and ``sha256(preimage)``. Returns a deterministic receipt dict.
    """
    if not isinstance(invoice, str):
        raise Bolt11Error('invalid_invoice', 'invoice must be a string')
    if preimage is not None and (not isinstance(preimage, str) or not _HEX64.match(preimage)):
        raise Bolt11Error('invalid_preimage', 'preimage must be 64 lowercase hex characters')
    if payment_hash is not None and (not isinstance(payment_hash, str) or not _HEX64.match(payment_hash)):
        raise Bolt11Error('invalid_payment_hash', 'payment_hash must be 64 lowercase hex characters')
    if sats is not None and (isinstance(sats, bool) or not isinstance(sats, int) or sats < 0):
        raise Bolt11Error('invalid_sats', 'sats must be a non-negative integer')
    if ref_id is not None and not isinstance(ref_id, str):
        raise Bolt11Error('invalid_ref_id', 'ref_id must be a string')
    if commitment is not None and (not isinstance(commitment, str) or not _HEX64.match(commitment)):
        raise Bolt11Error('invalid_commitment', 'commitment must be 64 lowercase hex characters')
    try:
        inv = decode_bolt11(invoice)
    except Bolt11Error as e:
        failed = {'rail': 'lightning', 'status': 'failed', 'settlement_verified': False,
                  'failures': [e.code], 'network': None, 'amount_msat': None, 'timestamp': None,
                  'payment_hash': None, 'sha256_preimage': None, 'ref_id': ref_id,
                  'commitment': commitment}
        failed['receipt_sha256'] = hashlib.sha256(repr(sorted(failed.items())).encode('utf-8')).hexdigest()
        return failed
    ph = inv['payment_hash']
    sha_pre = hashlib.sha256(_hex_to_bytes(preimage)).hexdigest() if preimage is not None else None
    failures = []
    if payment_hash is not None and payment_hash != ph:
        failures.append('payment_hash_mismatch')
    if preimage is not None and sha_pre != ph:
        failures.append('preimage_mismatch')
    if sats is not None and inv['amount_msat'] is not None and inv['amount_msat'] != sats * 1000:
        failures.append('amount_mismatch')
    receipt = {'rail': 'lightning', 'status': 'verified' if not failures else 'failed',
               'settlement_verified': not failures, 'failures': failures,
               'network': inv['network'], 'amount_msat': inv['amount_msat'], 'timestamp': inv['timestamp'],
               'payment_hash': ph, 'sha256_preimage': sha_pre, 'ref_id': ref_id,
               'commitment': commitment}
    receipt['receipt_sha256'] = hashlib.sha256(repr(sorted(receipt.items())).encode('utf-8')).hexdigest()
    return receipt
