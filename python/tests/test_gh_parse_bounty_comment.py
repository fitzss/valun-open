"""parse_bounty_comment: the four comment kinds this module renders, read back as plain text (Wave 42).

Standard library only (``python -m unittest discover -s tests`` runs this lane). The vectors in
spec/vectors/bounty-comments.json are the cross-language contract; spec/vectors/check_parity.py asserts the same
answers from js/src/gh.js.
"""
import json
import os
import unittest

from valun.gh import COMMENT_MAX, parse_bounty_comment

VECTORS = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                       'spec', 'vectors', 'bounty-comments.json')


def cases():
    with open(VECTORS, encoding='utf-8') as f:
        return json.load(f)['cases']


def rendered_comment(text):
    """The one comment of a renderer's recorded output that parses; None when the case holds no comment."""
    if isinstance(text, str) and text.startswith('## '):
        return text
    return None


class ParseBountyCommentVectors(unittest.TestCase):
    def test_every_vector(self):
        for case in cases():
            with self.subTest(case=case['name']):
                got = parse_bounty_comment(case['text'])
                for key, want in case['expect'].items():
                    self.assertEqual(got[key], want, f"{case['name']}: {key} == {got[key]!r}, expected {want!r}")

    def test_comment_max_is_the_github_limit(self):
        self.assertEqual(COMMENT_MAX, 65_536)

    def test_a_body_at_the_limit_is_read_not_refused(self):
        head = '## Valun PR gate: exempt\n'
        text = head + 'x' * (COMMENT_MAX - len(head))
        self.assertEqual(len(text), COMMENT_MAX)
        self.assertIs(parse_bounty_comment(text)['ok'], True)

    def test_it_returns_a_fresh_dict_each_call(self):
        first, second = parse_bounty_comment('## Valun PR gate: exempt'), parse_bounty_comment('## Valun PR gate: exempt')
        self.assertIsNot(first, second)
        first['ok'] = False
        self.assertIs(second['ok'], True)


if __name__ == '__main__':
    unittest.main()

WAVE33 = os.path.join(os.path.dirname(VECTORS), 'wave33.json')
GH_PAYOUT = os.path.join(os.path.dirname(VECTORS), 'gh-payout.json')
_RENDERED = {'bounty_markdown': 'bounty_bill', 'award_markdown': 'award_receipt', 'gate_markdown': 'pr_gate'}


class ParseBountyCommentRoundTrip(unittest.TestCase):
    """What the four renderers actually produced, read back: the ids and the issue the renderer was given come out of
    the comment the renderer wrote (spec/vectors/wave33.json, spec/vectors/gh-payout.json)."""

    def test_bounty_award_and_gate_comments(self):
        with open(WAVE33, encoding='utf-8') as f:
            cases = json.load(f)['cases']
        seen = 0
        for case in cases:
            kind = _RENDERED.get(case['kind'])
            if kind is None:
                continue
            with self.subTest(case=case['name']):
                got = parse_bounty_comment(case['expect']['markdown'])
                if got['code'] == 'not_valun_comment':   # the renderer's warning about a bill that does not verify
                    continue
                self.assertIs(got['ok'], True, f"{case['name']}: {got['code']}")
                self.assertEqual(got['kind'], kind)
                view = (case['args'].get('view') or {}).get('bill')
                if kind in ('bounty_bill', 'award_receipt') and view:
                    body = view
                    self.assertEqual(got['bill_id'], body['bill_id'])
                    self.assertEqual(got['repo'], body['repo'])
                    self.assertEqual(got['issue'], body['issue_number'])
                    self.assertEqual(got['counter_id'], body.get('counter_id'))
                seen += 1
        self.assertGreater(seen, 20, 'the wave33 vectors should hold the rendered comments')

    def test_payout_comments(self):
        with open(GH_PAYOUT, encoding='utf-8') as f:
            cases = json.load(f)['markdown']
        for case in cases:
            if not isinstance(case.get('report'), dict):   # a report that is not an object renders a refusal
                continue
            with self.subTest(case=case['name']):
                got = parse_bounty_comment(case['markdown'])
                if got['code'] == 'not_valun_comment':
                    continue
                self.assertIs(got['ok'], True, f"{case['name']}: {got['code']}")
                self.assertEqual(got['kind'], 'claim_payout')
                repo = case['report'].get('repo')
                if isinstance(repo, str) and repo.count('/') == 1 and ' ' not in repo:
                    self.assertEqual(got['repo'], repo)
                    self.assertEqual(got['issue'], case['report']['issue'])
