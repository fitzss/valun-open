"""BOLT11 / Bech32 p-tag payment_hash decoder & verifier (#75).

  - spec/vectors/bolt11.json: golden decode + fail-closed errors, and the verify receipt
    (minus receipt_sha256, which is per-language) + typed errors. Replayed here and by
    js/test/bolt11.test.js.
  - live parity: the same vectors through the JavaScript client (node) answer by answer,
    so a release never ships two clients that disagree on a BOLT11 verdict.
  - the CLI: `valun verify-settlement --rail lightning --bolt11 <INV> ...` exit codes and
    text; and record_tab_receipt's bolt11 cross-checks (payment_hash / preimage).
"""
import io
import json
import os
import shutil
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'python' / 'src'))

from valun import bolt11 as vb  # noqa: E402
from valun import client as vc  # noqa: E402

NODE = shutil.which('node')
VECTORS = json.loads((ROOT / 'spec' / 'vectors' / 'bolt11.json').read_text(encoding='utf-8'))
KW = ('preimage', 'payment_hash', 'sats', 'ref_id', 'commitment')


def _verify_args(case):
    return {k: case[k] for k in KW if k in case}


class DecodeVectors(unittest.TestCase):
    def test_golden_decode_matches_the_recorded_answer(self):
        for c in VECTORS['decode']:
            if 'expect_error' in c:
                with self.assertRaises(vb.Bolt11Error, msg=c['name']) as caught:
                    vb.decode_bolt11(c['invoice'])
                self.assertEqual(caught.exception.code, c['expect_error'], c['name'])
            else:
                self.assertEqual(vb.decode_bolt11(c['invoice']), c['expect'], c['name'])

    def test_headline_decodes(self):
        by = {c['name']: c for c in VECTORS['decode']}
        self.assertEqual(vb.decode_bolt11(by['lnbc_2500u_with_timestamp']['invoice'])['amount_msat'], 250000000)
        self.assertEqual(vb.decode_bolt11(by['lntb_10n']['invoice'])['network'], 'lntb')
        self.assertEqual(vb.decode_bolt11(by['lnbcrt_11p']['invoice'])['network'], 'lnbcrt')
        self.assertEqual(vb.decode_bolt11(by['lnbc_1_satoshi']['invoice'])['amount_msat'], 100000000000)
        self.assertIsNone(vb.decode_bolt11(by['no_timestamp']['invoice'])['timestamp'])
        for name, code in [('bad_checksum', 'invalid_bech32'), ('unknown_network', 'unknown_network'),
                           ('missing_p_tag', 'missing_p_tag'), ('duplicate_p_tag', 'duplicate_p_tag'),
                           ('bad_p_tag_length', 'bad_p_tag_length'), ('too_short', 'too_short')]:
            self.assertEqual(by[name]['expect_error'], code, name)


class VerifyVectors(unittest.TestCase):
    def test_receipt_and_typed_errors_match_the_recorded_answer(self):
        for c in VECTORS['verify']:
            if 'expect_error' in c:
                with self.assertRaises(vb.Bolt11Error, msg=c['name']) as caught:
                    vb.verify_bolt11_settlement(c['invoice'], **_verify_args(c))
                self.assertEqual(caught.exception.code, c['expect_error'], c['name'])
            else:
                r = vb.verify_bolt11_settlement(c['invoice'], **_verify_args(c))
                self.assertIn('receipt_sha256', r, c['name'])
                self.assertEqual(len(r['receipt_sha256']), 64, c['name'])
                r.pop('receipt_sha256')
                self.assertEqual(r, c['expect'], c['name'])

    def test_headline_verdicts(self):
        by = {c['name']: c for c in VECTORS['verify']}
        self.assertTrue(by['verified_preimage']['expect']['settlement_verified'])
        self.assertTrue(by['verified_both_and_sats']['expect']['settlement_verified'])
        self.assertEqual(by['verified_both_and_sats']['expect']['failures'], [])
        self.assertEqual(by['preimage_mismatch']['expect']['failures'], ['preimage_mismatch'])
        self.assertEqual(by['payment_hash_mismatch']['expect']['failures'], ['payment_hash_mismatch'])
        self.assertEqual(by['amount_mismatch']['expect']['failures'], ['amount_mismatch'])
        self.assertEqual(by['preimage_and_payment_hash_mismatch']['expect']['failures'],
                         ['payment_hash_mismatch', 'preimage_mismatch'])
        for name, code in [('invalid_preimage', 'invalid_preimage'), ('invalid_payment_hash', 'invalid_payment_hash'),
                           ('invalid_sats', 'invalid_sats'), ('invalid_commitment', 'invalid_commitment'),
                           ('invalid_ref_id', 'invalid_ref_id')]:
            self.assertEqual(by[name]['expect_error'], code, name)


class Parity(unittest.TestCase):
    @unittest.skipUnless(NODE, 'node is not installed')
    def test_javascript_gives_the_same_answer_to_every_vector(self):
        node = (
            "import fs from 'node:fs';\n"
            "import {pathToFileURL} from 'node:url';\n"
            "const m = await import(pathToFileURL(process.env.B11_MODULE).href);\n"
            "const doc = JSON.parse(fs.readFileSync(process.env.B11_VECTORS, 'utf8'));\n"
            "const out = {};\n"
            "for (const c of doc.decode) {\n"
            "  try { out['D:' + c.name] = m.decodeBolt11(c.invoice); }\n"
            "  catch (e) { out['D:' + c.name] = {__error: e.code}; }\n"
            "}\n"
            "for (const c of doc.verify) {\n"
            "  const kw = {}; for (const k of ['preimage','payment_hash','sats','ref_id','commitment']) if (k in c) kw[k] = c[k];\n"
            "  try { const r = m.verifyBolt11Settlement(c.invoice, kw); delete r.receipt_sha256; out['V:' + c.name] = r; }\n"
            "  catch (e) { out['V:' + c.name] = {__error: e.code}; }\n"
            "}\n"
            "process.stdout.write(JSON.stringify(out));\n"
        )
        proc = subprocess.run([NODE, '--input-type=module', '-e', node], cwd=str(ROOT),
                              capture_output=True, text=True, encoding='utf-8', timeout=120,
                              env=dict(os.environ, B11_MODULE=str(ROOT / 'js' / 'src' / 'bolt11.js'),
                                       B11_VECTORS=str(ROOT / 'spec' / 'vectors' / 'bolt11.json')))
        self.assertEqual(proc.returncode, 0, proc.stderr[-3000:])
        js = json.loads(proc.stdout)
        mine = {}
        for c in VECTORS['decode']:
            try:
                mine['D:' + c['name']] = vb.decode_bolt11(c['invoice'])
            except vb.Bolt11Error as e:
                mine['D:' + c['name']] = {'__error': e.code}
        for c in VECTORS['verify']:
            try:
                r = vb.verify_bolt11_settlement(c['invoice'], **_verify_args(c))
                r.pop('receipt_sha256', None)
                mine['V:' + c['name']] = r
            except vb.Bolt11Error as e:
                mine['V:' + c['name']] = {'__error': e.code}
        self.assertEqual(len(js), len(mine))
        for key in sorted(mine):
            self.assertIn(key, js, key)
            self.assertEqual(json.loads(json.dumps(mine[key], sort_keys=True)),
                             json.loads(json.dumps(js[key], sort_keys=True)), key)


class Cli(unittest.TestCase):
    def _run(self, args):
        from valun import cli
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = cli.main(args)
        return code, out.getvalue(), err.getvalue()

    def test_verify_settlement_lightning_json_and_exit_codes(self):
        matching = VECTORS['record']['matching']
        mismatching = VECTORS['record']['mismatching']
        pre = VECTORS['preimage']
        code, out, _ = self._run(['verify-settlement', '--rail', 'lightning', '--bolt11', matching,
                                  '--preimage', pre, '--sats', '250000', '--json'])
        self.assertEqual(code, 0)
        r = json.loads(out)
        self.assertEqual(r['status'], 'verified')
        self.assertTrue(r['settlement_verified'])
        self.assertEqual(r['network'], 'lnbc')
        code, out, err = self._run(['verify-settlement', '--rail', 'lightning', '--bolt11', matching,
                                    '--preimage', 'cd' * 32])
        self.assertEqual(code, 1)
        self.assertIn('preimage_mismatch', out)
        code, out, err = self._run(['verify-settlement', '--rail', 'lightning'])
        self.assertEqual(code, 2)
        self.assertIn('requires --bolt11', err)
        code, out, err = self._run(['verify-settlement', '--rail', 'lightning', '--bolt11', 'lnbc-bad'])
        self.assertEqual(code, 1)
        self.assertIn('invalid_bech32', out)
        code, _, err = self._run(['verify-settlement', '--rail', 'lightning', '--bolt11', matching,
                                  '--preimage', pre, '--sats', '-1'])
        self.assertEqual(code, 2)
        self.assertIn('invalid_sats', err)


def _statement():
    import hashlib
    from valun import basis as vbasis
    secret = bytes.fromhex('11' * 32)
    pub = vbasis.public_key(secret).hex()
    statement = {'protocol': 'valun-tab-statement/1', 'network': vc.TESTNET, 'tracker_nft_id': 'ab' * 32,
                 'denomination': 'erg', 'as_of': '2026-01-02T12:00:00.000Z',
                 'party_a': {'id': 'vp_a1a1a1a1a1a1', 'handle': 'alice', 'pubkey': pub},
                 'party_b': {'id': 'vp_b0b0b0b0b0b0', 'handle': 'bob', 'pubkey': pub},
                 'gross_a_to_b': 10, 'gross_b_to_a': 40,
                 'residual': {'issuer_id': 'vp_b0b0b0b0b0b0', 'issuer_pubkey': pub,
                              'creditor_id': 'vp_a1a1a1a1a1a1', 'creditor_pubkey': pub, 'amount': 30}}
    return {'statement': statement,
            'statement_hash': hashlib.sha256(json.dumps(statement, sort_keys=True, ensure_ascii=False,
                                                         separators=(',', ':')).encode()).hexdigest(),
            'settleable_residual': {'direction': 'they_owe', 'amount': 30},
            'tracker_residual': 30, 'receipted_off_tracker': 0, 'unreceipted_residual': 30,
            'receipt_reconciliation_required': False, 'tracker_mutated': False}


class RecordTabReceipt(unittest.TestCase):
    def _client(self):
        from valun import basis as vbasis
        secret = bytes.fromhex('11' * 32)
        state = {'server': 'https://valun.invalid', 'participant_id': 'vp_a1a1a1a1a1a1',
                 'pubkey': vbasis.public_key(secret).hex(), 'network': vc.TESTNET,
                 'pins': {'tracker_nft_id': 'ab' * 32, 'denomination': 'erg'}}
        store = type('S', (), {
            'state': state,
            'token': lambda self: 'vpa_x', 'secret': lambda self: secret.hex(),
            'save': lambda self: None})()
        c = vc.Client(store)
        c.request = lambda *a, **k: {}
        return c

    def test_bolt11_cross_checks_payment_hash_and_preimage(self):
        pre = VECTORS['preimage']
        ph = VECTORS['payment_hash']
        matching = VECTORS['record']['matching']
        mismatching = VECTORS['record']['mismatching']
        c = self._client()

        def check(proof):
            try:
                c.record_tab_receipt('bob', 12, 'testnet-ack', proof=proof,
                                     statement=_statement(), timestamp='2026-01-02T12:00:01.000Z')
                return None
            except vc.ValunError as e:
                return e.code

        self.assertIsNone(check({'preimage': pre, 'payment_hash': ph, 'bolt11': matching}),
                          'a valid invoice whose p-hash is sha256(preimage) must pass')
        # the invoice's p-hash differs from the supplied payment_hash (preimage/payment_hash stay consistent)
        self.assertEqual(check({'preimage': pre, 'payment_hash': ph, 'bolt11': mismatching}),
                         'bolt11_payment_hash_mismatch')
        # an opaque, non-Bech32 bolt11 is refused
        self.assertEqual(check({'preimage': pre, 'payment_hash': ph, 'bolt11': 'lntbs-test'}),
                         'invalid_bolt11')


if __name__ == '__main__':
    unittest.main()
