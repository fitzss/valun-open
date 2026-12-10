"""parse_bounty_comment round-trips + adversarial cases (#17).

unittest-style (no pytest import): the sandbox gate runs
`python3 -m unittest` without pytest installed.
"""
import unittest

from valun.gh import parse_bounty_comment

BILL = "vb_0123456789abcdef"


class TestParseBountyComment(unittest.TestCase):
    def test_non_string_refuses_not_text(self):
        self.assertEqual(parse_bounty_comment(None)["code"], "not_text")
        self.assertEqual(parse_bounty_comment(42)["code"], "not_text")
        self.assertEqual(parse_bounty_comment(b"## Bounty bill")["code"], "not_text")

    def test_too_long_refuses(self):
        text = "## Bounty bill for `o/r#1`\n" + "x" * 65536
        self.assertEqual(parse_bounty_comment(text)["code"], "too_long")

    def test_plain_comment_is_not_valun(self):
        r = parse_bounty_comment("nice work, see vb_0123456789abcdef")
        self.assertEqual(r["code"], "not_valun_comment")
        self.assertIsNone(r["kind"])

    def test_minimal_bill_round_trip_shape(self):
        r = parse_bounty_comment(f"## Bounty bill for `own-er/re.po#42`\n\nbill `{BILL}`\n")
        self.assertEqual(r, {"ok": True, "code": None, "kind": "bounty_bill",
                             "bill_id": BILL, "deal_id": None, "counter_id": None,
                             "repo": "own-er/re.po", "issue": 42})

    def test_two_different_bill_ids_are_ambiguous(self):
        r = parse_bounty_comment(
            f"## Bounty bill for `o/r#1`\n\n`{BILL}` and `vb_fedcba9876543210`\n")
        self.assertEqual(r["code"], "ambiguous")
        self.assertFalse(r["ok"])

    def test_uppercase_and_short_hex_are_malformed(self):
        for bad in ("vb_0123456789ABCDEF", "vb_0123", "vb_0123456789abcdef99"):
            r = parse_bounty_comment(f"## Bounty bill for `o/r#1`\n\n`{bad}`\n")
            self.assertEqual(r["code"], "malformed", bad)

    def test_template_placeholders_are_not_malformed(self):
        r = parse_bounty_comment(
            "## Valun PR gate: bond requested\n\n```\nValun-Bond: vd_<16 hex digits>\n```\n")
        self.assertTrue(r["ok"])
        self.assertEqual(r["kind"], "pr_gate")
        self.assertIsNone(r["deal_id"])

    def test_claim_payout_takes_first_deal_id(self):
        text = ("## Valun bounty payout for `o/r#9`: offered\n\n"
                "**Funded by:** deal `vd_aaaaaaaaaaaaaaaa`\n**Payout deal:** `vd_bbbbbbbbbbbbbbbb`\n")
        r = parse_bounty_comment(text)
        self.assertTrue(r["ok"])
        self.assertEqual(r["deal_id"], "vd_aaaaaaaaaaaaaaaa")
        self.assertEqual(r["repo"], "o/r")
        self.assertEqual(r["issue"], 9)


    def test_two_kind_heads_are_ambiguous(self):
        r = parse_bounty_comment(
            "## Bounty bill for `o/r#1`\n\nbill `vb_0123456789abcdef`\n\n"
            "## Valun PR gate: bond requested\n")
        self.assertEqual(r["code"], "ambiguous")
        self.assertFalse(r["ok"])
        self.assertIsNone(r["kind"])

    def test_malformed_beside_valid_refuses(self):
        r = parse_bounty_comment(
            "## Bounty bill for `o/r#1`\n\nbill `vb_0123456789abcdef` "
            "(typo copy: `vb_0123456789ABCDEF`)\n")
        self.assertEqual(r["code"], "malformed")

    def test_glued_prefix_is_not_an_id(self):
        r = parse_bounty_comment(
            "## Bounty bill for `o/r#1`\n\nref `xvb_0123456789abcdef`\n")
        # glued prefix: no valid id, and the loose scan still refuses it as
        # a malformed lookalike rather than reading a bill out of it.
        self.assertIsNone(r["bill_id"])
        self.assertEqual(r["code"], "malformed")

    def test_same_head_twice_is_one_kind(self):
        r = parse_bounty_comment(
            "## Bounty bill for `o/r#1`\n\nbill `vb_0123456789abcdef`\n\n"
            "see also ## Bounty bill for `o/r#1` above\n")
        self.assertTrue(r["ok"])
        self.assertEqual(r["bill_id"], BILL)


if __name__ == "__main__":
    unittest.main()
