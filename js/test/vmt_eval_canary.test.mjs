import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

test('vmt_eval_canary_harness golden vectors', async () => {
    const data = JSON.parse(fs.readFileSync('spec/vectors/vmt_eval_canary.json', 'utf8'));
    assert.strictEqual(data.task_id, 'vmt_eval_canary_harness');
    assert.ok(Array.isArray(data.vectors));
    assert.ok(data.vectors.length >= 1);
    const v = data.vectors[0];
    assert.ok(v.uri.startsWith('zcash:'));
    assert.strictEqual(v.expected.amount, '0.001');
    assert.strictEqual(v.expected.memo, 'ValunCanary');
});