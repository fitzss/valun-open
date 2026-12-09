import unittest
from valun import coop

C0, C1, C2, C3 = coop.COOP_CAPABILITIES[:4]


class VmtCoopDenseCyclesTests(unittest.TestCase):
    def test_four_party_rejected_quarantined_excluded_dense_dedup(self):
        four = coop.match_coop_cycles([
            {'handle': 'a', 'offers': [C0], 'wants': [C1]},
            {'handle': 'b', 'offers': [C1], 'wants': [C2]},
            {'handle': 'c', 'offers': [C2], 'wants': [C3]},
            {'handle': 'd', 'offers': [C3], 'wants': [C0]},
        ])
        self.assertEqual(len(four['cycles']), 0)

        quar = coop.match_coop_cycles([
            {'handle': 'alice', 'offers': [C0], 'wants': [C1]},
            {'handle': 'bob', 'offers': [C1], 'wants': [C0], 'quarantined': True},
            {'handle': 'carol', 'offers': [C1], 'wants': [C0], 'status': 'quarantined'},
        ])
        self.assertEqual(len(quar['cycles']), 0)

        dense = coop.match_coop_cycles([
            {'handle': 'zoe', 'offers': [C0, C1], 'wants': [C1, C2]},
            {'handle': 'amy', 'offers': [C1, C2], 'wants': [C0, C1]},
            {'handle': 'ben', 'offers': [C2, C0], 'wants': [C1, C0]},
        ])
        self.assertTrue(any(c['type'] == 'two_way' for c in dense['cycles']))
        self.assertTrue(any(c['type'] == 'three_way' for c in dense['cycles']))
        keys = ['->'.join(c['handles']) for c in dense['cycles']]
        self.assertEqual(len(set(keys)), len(keys))
        for c in dense['cycles']:
            self.assertEqual(c['handles'][0], sorted(c['handles'])[0])


if __name__ == '__main__':
    unittest.main()
