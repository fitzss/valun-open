import hashlib
import unittest

from valun import bolt11
from valun.bolt11 import Bolt11Error, decode_bolt11, verify_lightning_settlement, verify_settlement

CHARSET = bolt11.BECH32_CHARSET

SPEC_INVOICE = (
    'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypq'
    'dq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz'
    '5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp'
)
SPEC_HASH = '0001020304050607080900010203040506070809000102030405060708090102'


def _words(values, frombits, tobits, pad=True):
    return bolt11._convertbits(list(values), frombits, tobits, pad)


def _bech32(hrp, words):
    hrp_part = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    values = list(words) + [0] * 6
    poly = bolt11._polymod(hrp_part + values) ^ 1
    checksum = [(poly >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + '1' + ''.join(CHARSET[w] for w in list(words) + checksum)


def make_invoice(hrp='lnbc2500u', payment_hash=None, preimage=None, timestamp=1700000000,
                 extra_tags=(), drop_p=False, duplicate_p=False, expiry=3600):
    if payment_hash is None:
        preimage = preimage or bytes(range(32))
        payment_hash = hashlib.sha256(preimage).hexdigest()
    p_words = _words(bytes.fromhex(payment_hash), 8, 5, True)
    words = [(timestamp >> 5 * (6 - i)) & 31 for i in range(7)]
    if not drop_p:
        words += [1] + [(len(p_words) >> 5) & 31, len(p_words) & 31] + p_words
    if duplicate_p:
        words += [1] + [(len(p_words) >> 5) & 31, len(p_words) & 31] + p_words
    x_words = []
    value = expiry
    while value:
        x_words.append(value & 31)
        value >>= 5
    x_words = list(reversed(x_words)) or [0]
    words += [6] + [(len(x_words) >> 5) & 31, len(x_words) & 31] + x_words
    words += list(extra_tags)
    words += [0] * 104  # a 65-byte signature is not checked offline
    return _bech32(hrp, words)


class DecodeBolt11(unittest.TestCase):
    def test_spec_example_decodes(self):
        inv = decode_bolt11(SPEC_INVOICE)
        self.assertEqual(inv['network'], 'mainnet')
        self.assertEqual(inv['amount_msat'], 250_000_000)
        self.assertEqual(inv['payment_hash'], SPEC_HASH)
        self.assertEqual(inv['timestamp'], 1496314658)
        self.assertEqual(inv['expiry'], 60)
        self.assertEqual(inv['description'], '1 cup coffee')

    def test_networks_and_multipliers(self):
        cases = [
            ('lnbc1', 'mainnet', 100_000_000_000),
            ('lnbc2500u', 'mainnet', 250_000_000),
            ('lntb10m', 'testnet', 1_000_000_000),
            ('lnbcrt5n', 'regtest', 500),
            ('lnbc10p', 'mainnet', 1),
        ]
        for hrp, network, msat in cases:
            with self.subTest(hrp=hrp):
                inv = decode_bolt11(make_invoice(hrp=hrp))
                self.assertEqual(inv['network'], network)
                self.assertEqual(inv['amount_msat'], msat)

    def test_amountless_invoice(self):
        self.assertIsNone(decode_bolt11(make_invoice(hrp='lnbc'))['amount_msat'])

    def test_bad_amount(self):
        for hrp in ('lnbc1p', 'lnbc1x', 'lnbc01m', 'lnbcm'):
            with self.subTest(hrp=hrp):
                with self.assertRaises(Bolt11Error):
                    decode_bolt11(make_invoice(hrp=hrp))

    def test_checksum_mixed_case_and_alphabet(self):
        inv = make_invoice()
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(inv[:-1] + ('q' if inv[-1] != 'q' else 'p'))
        self.assertEqual(caught.exception.code, 'bad_checksum')
        mixed = inv[:10].upper() + inv[10:]
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(mixed)
        self.assertEqual(caught.exception.code, 'mixed_case')
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(inv[:-1] + 'b')
        self.assertEqual(caught.exception.code, 'invalid_bech32')
        with self.assertRaises(Bolt11Error):
            decode_bolt11('lnbc1')
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')
        self.assertEqual(caught.exception.code, 'invalid_hrp')

    def test_uppercase_bech32_is_accepted(self):
        inv = decode_bolt11(make_invoice().upper())
        self.assertEqual(inv['network'], 'mainnet')

    def test_fails_closed_on_payment_hash_field(self):
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(make_invoice(drop_p=True))
        self.assertEqual(caught.exception.code, 'missing_payment_hash')
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(make_invoice(duplicate_p=True))
        self.assertEqual(caught.exception.code, 'duplicate_tag')
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(SPEC_INVOICE[:-8] + 'qqqqqq')
        self.assertIn(caught.exception.code, ('bad_checksum', 'invalid_bech32'))

    def test_p_field_must_be_32_bytes(self):
        # Build a p tag of 33 bytes (53 words) directly.
        ts = [0] * 7
        words = list(ts) + [1, 1, 21] + [0] * 53 + [0] * 104
        with self.assertRaises(Bolt11Error) as caught:
            decode_bolt11(_bech32('lnbc', words))
        self.assertEqual(caught.exception.code, 'invalid_payment_hash')


class VerifyLightningSettlement(unittest.TestCase):
    def setUp(self):
        self.preimage = bytes(range(32))
        self.payment_hash = hashlib.sha256(self.preimage).hexdigest()
        self.invoice = make_invoice(payment_hash=self.payment_hash)
        self.payload = {
            'bolt11': self.invoice,
            'preimage': self.preimage.hex(),
            'sats': 250_000,
            'ref_id': 'ref-123',
            'commitment': 'aa' * 32,
        }

    def test_verified_receipt_is_deterministic(self):
        res = verify_lightning_settlement(self.payload)
        self.assertEqual(res['status'], 'verified')
        self.assertTrue(res['settlement_verified'])
        self.assertEqual(res['rail'], 'lightning')
        self.assertEqual(res['network'], 'mainnet')
        self.assertEqual(res['amount_msat'], 250_000_000)
        self.assertEqual(res['payment_hash'], self.payment_hash)
        self.assertEqual(res['preimage_sha256'], self.payment_hash)
        self.assertEqual(res['ref_id'], 'ref-123')
        self.assertEqual(res['commitment'], 'aa' * 32)
        self.assertEqual(res['failures'], [])
        again = verify_lightning_settlement(dict(self.payload))
        self.assertEqual(res, again)
        self.assertEqual(len(res['verification_sha256']), 64)

    def test_preimage_mismatch_fails_closed(self):
        bad = bytes([1]) * 32
        res = verify_lightning_settlement(dict(self.payload, preimage=bad.hex()))
        self.assertFalse(res['settlement_verified'])
        self.assertIn('preimage_mismatch', res['failures'])

    def test_sats_mismatch(self):
        res = verify_lightning_settlement(dict(self.payload, sats=1))
        self.assertFalse(res['settlement_verified'])
        self.assertIn('amount_mismatch', res['failures'])

    def test_missing_amount_in_invoice(self):
        payload = dict(self.payload, bolt11=make_invoice(hrp='lnbc', payment_hash=self.payment_hash))
        res = verify_lightning_settlement(payload)
        self.assertIn('amount_missing', res['failures'])

    def test_bad_inputs_raise(self):
        for change in ({'preimage': 'zz'}, {'sats': 0}, {'sats': -1}, {'ref_id': '!'}, {'commitment': '00'}):
            with self.subTest(change=change):
                with self.assertRaises(Bolt11Error):
                    verify_lightning_settlement(dict(self.payload, **change))
        with self.assertRaises(Bolt11Error):
            verify_lightning_settlement({'bolt11': 'garbage', 'preimage': self.preimage.hex()})

    def test_verify_settlement_routes_lightning(self):
        res = verify_settlement(dict(self.payload, rail='lightning'))
        self.assertTrue(res['settlement_verified'])
        with self.assertRaises(Bolt11Error):
            verify_settlement(dict(self.payload, rail='dogecoin'))


if __name__ == '__main__':
    unittest.main()
