import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchCoopCycles, COOP_CAPABILITIES} from '../src/coop.js';

const [C0, C1, C2, C3] = COOP_CAPABILITIES;

test('vmt_coop_dense_cycles: rejects 4-party-only rings, excludes quarantined members, deduplicates dense 2/3-way cycles', () => {
  const fourRing = matchCoopCycles([
    {handle: 'a', offers: [C0], wants: [C1]},
    {handle: 'b', offers: [C1], wants: [C2]},
    {handle: 'c', offers: [C2], wants: [C3]},
    {handle: 'd', offers: [C3], wants: [C0]},
  ]);
  assert.equal(fourRing.cycles.length, 0);

  const quarantined = matchCoopCycles([
    {handle: 'alice', offers: [C0], wants: [C1]},
    {handle: 'bob', offers: [C1], wants: [C0], quarantined: true},
    {handle: 'carol', offers: [C1], wants: [C0], status: 'quarantined'},
  ]);
  assert.equal(quarantined.cycles.length, 0);

  const dense = matchCoopCycles([
    {handle: 'zoe', offers: [C0, C1], wants: [C1, C2]},
    {handle: 'amy', offers: [C1, C2], wants: [C0, C1]},
    {handle: 'ben', offers: [C2, C0], wants: [C1, C0]},
  ]);
  assert.ok(dense.cycles.some(c => c.type === 'two_way'));
  assert.ok(dense.cycles.some(c => c.type === 'three_way'));
  const keys = dense.cycles.map(c => c.handles.join('->'));
  assert.equal(new Set(keys).size, keys.length);
  for (const c of dense.cycles) {
    assert.equal(c.handles[0], [...c.handles].sort()[0]);
  }
});
