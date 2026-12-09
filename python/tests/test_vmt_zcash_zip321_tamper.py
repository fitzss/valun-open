import unittest
from valun import zcash as vz
from valun import _engine_common as ec


class VmtZcashZip321TamperTests(unittest.TestCase):
    def setUp(self):
        self.ua = vz.encode_zip316_unified_address('u', [(0x03, bytes([7]) * 43)])
        self.valid = vz.build_zcash_zip321_uri(
            address=self.ua, amount_zatoshi=5_000_000, kind='tab_settlement',
            ref_id='vtab_aabbccdd11223344', commitment_sha256=ec.sha256('vmt-zcash-zip321-tamper'),
        )
        self.memo = self.valid['memo']['memo_base64url']

    def _assert_code(self, uri, expected):
        with self.assertRaises(vz.ZcashError) as ctx:
            vz.parse_zcash_zip321_uri(uri)
        self.assertEqual(ctx.exception.code, expected)

    def test_duplicate_keys_scientific_transparent_and_mismatch(self):
        self._assert_code(f"{self.valid['zip321_uri']}&amount=0.05", 'invalid_zip321_uri')
        self._assert_code(f"{self.valid['zip321_uri']}&memo={self.memo}", 'invalid_zip321_uri')
        self._assert_code(f"zcash:{self.ua}?amount=5e-2&memo={self.memo}", 'invalid_amount')
        self._assert_code(f"zcash:{self.ua}?amount=1E2&memo={self.memo}", 'invalid_amount')
        self._assert_code(f"zcash:t1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU?amount=0.05&memo={self.memo}", 'transparent_address_refused')
        self._assert_code(f"zcash:t3Vz22vK5z2LcKEdg16Yv4FFneEL1zg9ojd?amount=0.05&memo={self.memo}", 'transparent_address_refused')
        self._assert_code(f"zcash:{self.ua}?amount=0.06&memo={self.memo}", 'amount_mismatch')


if __name__ == '__main__':
    unittest.main()
