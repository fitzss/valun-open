import base64
import unittest
from valun import zcash as vz


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode('ascii').rstrip('=')


class VmtZcashMemoUtf8Tests(unittest.TestCase):
    def test_512b_boundary_513b_multibyte_utf8_and_noncanonical_base64url(self):
        exact_512 = b'a' * 508 + '€a'.encode('utf-8')
        self.assertEqual(len(exact_512), 512)
        with self.assertRaises(vz.ZcashError) as ctx1:
            vz.decode_valun_zcash_memo(b64u(exact_512))
        self.assertEqual(ctx1.exception.code, 'invalid_memo')

        over_513 = b'a' * 510 + '€'.encode('utf-8')
        self.assertEqual(len(over_513), 513)
        with self.assertRaises(vz.ZcashError) as ctx2:
            vz.decode_valun_zcash_memo(b64u(over_513))
        self.assertEqual(ctx2.exception.code, 'memo_too_large')

        valid = vz.encode_valun_zcash_memo(
            ref_id='vtab_aabbccdd11223344', amount_zatoshi=100_000,
            commitment_sha256='a' * 64,
        )
        self.assertLessEqual(valid['byte_length'], 512)
        self.assertEqual(vz.decode_valun_zcash_memo(valid['memo_base64url'])['amount_zatoshi'], 100_000)
        for bad in (valid['memo_base64url'] + '=', 'AB'):
            with self.assertRaises(vz.ZcashError) as ctx_bad:
                vz.decode_valun_zcash_memo(bad)
            self.assertEqual(ctx_bad.exception.code, 'invalid_memo')


if __name__ == '__main__':
    unittest.main()
