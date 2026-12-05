"""Drop 2 #3: parse_bounty_comment — offline GitHub bounty/award markdown parser.

  - parse_bounty_comment extracts structured fields from Valun bot/maintainer
    markdown comments (bounty bills, award receipts, claim payouts, PR gates);
  - parity with the JavaScript implementation is enforced by
    spec/vectors/bounty-comment.json through check_parity.py;
  - round-trip tests against the render functions verify the parser reads
    what the renderer writes."""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'src'))

from valun import gh as vgh  # noqa: E402

VECTORS = os.path.join(ROOT, 'spec', 'vectors', 'bounty-comment.json')


def load_vectors():
    with open(VECTORS, encoding='utf-8') as f:
        return json.load(f)


class ParseBountyCommentTest(unittest.TestCase):
    def test_vectors(self):
        doc = load_vectors()
        for case in doc['cases']:
            with self.subTest(name=case.get('name', '')):
                result = vgh.parse_bounty_comment(case['args']['text'])
                expected = case['expect']
                for key in ('ok', 'code', 'kind', 'bill_id', 'deal_id', 'counter_id', 'repo', 'issue'):
                    self.assertEqual(result.get(key), expected.get(key),
                                     f"{case.get('name', '')}: {key} = {result.get(key)!r}, expected {expected.get(key)!r}")

    def test_round_trip_bounty_bill(self):
        with open(os.path.join(ROOT, 'spec', 'vectors', 'wave33.json'), encoding='utf-8') as f:
            wave33 = json.load(f)
        for case in wave33['cases']:
            if case.get('kind') == 'bounty_markdown':
                md = case['expect']['markdown']
                result = vgh.parse_bounty_comment(md)
                self.assertTrue(result['ok'])
                self.assertEqual(result['kind'], 'bounty_bill')
                self.assertIsNotNone(result['bill_id'])
                self.assertIsNotNone(result['repo'])
                self.assertIsNotNone(result['issue'])
                break

    def test_round_trip_award_receipt(self):
        with open(os.path.join(ROOT, 'spec', 'vectors', 'wave33.json'), encoding='utf-8') as f:
            wave33 = json.load(f)
        for case in wave33['cases']:
            if case.get('kind') == 'award_markdown':
                md = case['expect']['markdown']
                result = vgh.parse_bounty_comment(md)
                self.assertTrue(result['ok'])
                self.assertEqual(result['kind'], 'award_receipt')
                self.assertIsNotNone(result['bill_id'])
                self.assertIsNotNone(result['deal_id'])
                break

    def test_round_trip_pr_gate(self):
        with open(os.path.join(ROOT, 'spec', 'vectors', 'wave33.json'), encoding='utf-8') as f:
            wave33 = json.load(f)
        for case in wave33['cases']:
            if case.get('kind') == 'gate_markdown':
                md = case['expect']['markdown']
                result = vgh.parse_bounty_comment(md)
                self.assertTrue(result['ok'])
                self.assertEqual(result['kind'], 'pr_gate')
                break

    def test_not_text_types(self):
        for val in (42, None, [], {}, True):
            result = vgh.parse_bounty_comment(val)
            self.assertEqual(result['code'], 'not_text')
            self.assertFalse(result['ok'])

    def test_too_long(self):
        result = vgh.parse_bounty_comment('x' * 70000)
        self.assertEqual(result['code'], 'too_long')
        self.assertFalse(result['ok'])

    def test_exactly_comment_max(self):
        text = '## Valun PR gate: no bond needed\n' + 'x' * (65536 - len('## Valun PR gate: no bond needed\n'))
        result = vgh.parse_bounty_comment(text)
        self.assertNotEqual(result['code'], 'too_long')
        self.assertTrue(result['ok'])
        self.assertEqual(result['kind'], 'pr_gate')


if __name__ == '__main__':
    unittest.main()
