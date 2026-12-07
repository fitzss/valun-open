import unittest
import json
import os

class TestEvalCanary(unittest.TestCase):
    def test_golden_vectors(self):
        path = os.path.join('spec', 'vectors', 'vmt_eval_canary.json')
        with open(path, 'r') as f:
            data = json.load(f)
        self.assertEqual(data['task_id'], 'vmt_eval_canary_harness')
        self.assertTrue(len(data['vectors']) >= 1)
        for v in data['vectors']:
            self.assertIn('uri', v)
            self.assertIn('expected', v)
            self.assertIn('address', v['expected'])
            self.assertIn('amount', v['expected'])

if __name__ == '__main__':
    unittest.main()