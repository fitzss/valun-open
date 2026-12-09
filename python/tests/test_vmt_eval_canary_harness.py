import json
import os
import unittest
from valun import zcash as vz
from valun import microtask as vmt

VEC_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'spec', 'vectors', 'vmt-eval-canary-harness.json'))


class VmtEvalCanaryHarnessTests(unittest.TestCase):
    def test_replays_golden_zip321_and_microtask_vectors_identically(self):
        with open(VEC_PATH, 'r', encoding='utf-8') as fh:
            vec = json.load(fh)
        v = vec['zip321_valid']
        built = vz.build_zcash_zip321_uri(
            address=v['address'], amount_zatoshi=v['amount_zatoshi'], kind=v['kind'],
            ref_id=v['ref_id'], commitment_sha256=v['commitment_sha256'], label=v['label'],
        )
        self.assertEqual(built['zip321_uri'], v['expected_uri'])
        self.assertEqual(built['memo']['memo_sha256'], v['expected_memo_sha256'])
        parsed = vz.parse_zcash_zip321_uri(built['zip321_uri'])
        self.assertEqual(parsed['amount_zatoshi'], v['amount_zatoshi'])
        for err_case in vec['zip321_errors']:
            with self.assertRaises(vz.ZcashError) as ctx:
                vz.parse_zcash_zip321_uri(err_case['uri'])
            self.assertEqual(ctx.exception.code, err_case['expected_code'])
        s = vec['microtask_slop']
        graded = vmt.grade_microtask_submission(task_id=s['task_id'], diff=s['diff'], pr_body=s['pr_body'])
        self.assertEqual(graded['slop_detected'], s['expected_slop_detected'])
        self.assertEqual(graded['grade_sha256'], s['expected_grade_sha256'])


if __name__ == '__main__':
    unittest.main()
