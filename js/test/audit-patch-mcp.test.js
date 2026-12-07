import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {CLIENT_PROMPTED_TOOLS, PRESENTMENT_READ_ONLY_TOOLS, ValunAgent, ValunError, harness, schemas, valunTools} from '../src/index.js';

const NAME = 'valun_audit_patch';
const PATCH = 'diff --git a/src/value.js b/src/value.js\n--- a/src/value.js\n+++ b/src/value.js\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 2;\n';

function isolatedAgent() {
  const reads = [];
  const client = new Proxy({deal() {}, complete() {}}, {
    get(target, key) {
      if (key in target) return target[key];
      reads.push(String(key));
      throw new Error(`unexpected client read: ${String(key)}`);
    },
  });
  const agent = new ValunAgent(client, {processConsents: true, consentsOnReads: true});
  agent.client = () => {
    reads.push('client()');
    throw new Error('offline audit must not use the client');
  };
  return {agent, reads};
}

function expected(args) {
  const job = {protocol: harness.HARNESS_JOB_PROTOCOL, job_type: harness.JOB_PATCH_AUDIT, patch: args.patch};
  for (const key of ['forbid_paths', 'require_tests']) if (Object.hasOwn(args, key)) job[key] = args[key];
  return harness.runPatchAudit(job);
}

test('shared Python/JavaScript vectors match every public result field offline', async () => {
  const vectors = JSON.parse(readFileSync(new URL('../../spec/vectors/audit-patch-mcp.json', import.meta.url), 'utf8'));
  const {agent, reads} = isolatedAgent();
  assert.equal(vectors.tool, NAME);
  for (const vector of vectors.cases) assert.deepEqual(await agent.callSafe(NAME, vector.arguments), vector.expect, vector.name);
  assert.deepEqual(reads, []);
});

test('audit definition extends the tools without changing the original 17 schemas', () => {
  const original = JSON.parse(readFileSync(new URL('./fixtures/schemas-python.json', import.meta.url), 'utf8')).tools;
  assert.equal(JSON.stringify(schemas.ALL), JSON.stringify(original));
  assert.equal(schemas.ALL.length, 17);
  assert.ok(!schemas.ALL.some(tool => tool.name === NAME));
  assert.equal(schemas.PRESENTMENT_TOOLS.filter(tool => tool.name === NAME).length, 1);
  assert.deepEqual(schemas.AUDIT_PATCH.parameters.required, ['patch']);
  assert.deepEqual(Object.keys(schemas.AUDIT_PATCH.parameters.properties), ['patch', 'forbid_paths', 'require_tests']);
  assert.ok(Object.isFrozen(schemas.AUDIT_PATCH.parameters.properties.forbid_paths.items));
  assert.ok(PRESENTMENT_READ_ONLY_TOOLS.includes(NAME));
  assert.ok(!CLIENT_PROMPTED_TOOLS.includes(NAME));
});

test('clean and flagged audits equal the harness result and never use the client', async () => {
  const {agent, reads} = isolatedAgent();
  const inputs = [
    {patch: PATCH},
    {patch: PATCH, require_tests: true},
    {patch: PATCH, forbid_paths: ['src/']},
    {patch: PATCH.replaceAll('src/value.js', '.github/workflows/ci.yml')},
    {patch: PATCH.replace('+export const value = 2;', '+github_pat_synthetic_test_marker')},
  ];
  for (const args of inputs) {
    const before = structuredClone(args);
    assert.deepEqual(await agent.callSafe(NAME, args), expected(args));
    assert.deepEqual(args, before);
  }
  assert.equal((await agent.call(NAME, inputs[0])).verdict, 'clean');
  for (const args of inputs.slice(1)) assert.equal((await agent.call(NAME, args)).verdict, 'flagged');
  assert.deepEqual(reads, []);
});

test('optional defaults and unknown read arguments preserve the harness contract', async () => {
  const {agent, reads} = isolatedAgent();
  const plain = await agent.call(NAME, {patch: PATCH});
  assert.deepEqual(await agent.call(NAME, {patch: PATCH, forbid_paths: [], require_tests: false}), plain);
  assert.deepEqual(await agent.call(NAME, {patch: PATCH, files: {'src/value.js': 'ignored'}, job_type: 'run-entry'}), plain);
  assert.equal(plain.patch_audit.applies_cleanly, null);
  assert.equal((await agent.callSafe(NAME, JSON.stringify({patch: PATCH}))).error, 'bad_arguments');
  assert.deepEqual(reads, []);
});

test('invalid types and harness validation errors are structured refusals before any client access', async () => {
  const {agent, reads} = isolatedAgent();
  for (const args of [{}, {patch: null}, {patch: 9}, {patch: PATCH, forbid_paths: 'src/'},
    {patch: PATCH, require_tests: 'true'}, []]) {
    const result = await agent.callSafe(NAME, args);
    assert.equal(result.error, 'bad_arguments');
    assert.equal(typeof result.message, 'string');
  }
  for (const [args, code] of [
    [{patch: PATCH, forbid_paths: [9]}, 'bad_forbid_paths'],
    [{patch: PATCH, forbid_paths: null}, 'bad_forbid_paths'],
    [{patch: PATCH, require_tests: null}, 'bad_require_tests'],
    [{patch: ''}, 'bad_patch'],
    [{patch: '\ud800'}, 'bad_patch'],
    [{patch: 'x'.repeat(harness.PATCH_MAX_BYTES + 1)}, 'too_large'],
  ]) {
    const result = await agent.callSafe(NAME, args);
    assert.equal(result.error, code);
    assert.deepEqual(Object.keys(result), ['error', 'message']);
    await assert.rejects(agent.call(NAME, args), error => error instanceof ValunError && error.code === code);
  }
  assert.deepEqual(reads, []);
});

test('audit runs without approvals in every adapter mode and exposes closed-world read-only hints', async () => {
  for (const mode of [null, 'ask', 'none', 'console', 'client-prompt']) {
    const {agent, reads} = isolatedAgent();
    const prompts = [];
    const options = {network: schemas.TESTNET, server: 'https://unused.invalid', compact: false};
    if (mode !== null) options.approvals = mode;
    if (mode === 'ask') options.approve = (...args) => { prompts.push(args); return false; };
    const tool = valunTools(agent, options).find(tool => tool.name === NAME);
    assert.deepEqual(tool.annotations, {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false});
    assert.equal(tool._meta, undefined);
    assert.equal(await agent.isCommitment(NAME, {patch: PATCH}), false);
    assert.deepEqual(await tool.execute({patch: PATCH}), expected({patch: PATCH}));
    assert.deepEqual(await tool.execute(JSON.stringify({patch: PATCH})), expected({patch: PATCH}));
    assert.equal((await tool.execute({patch: 1})).error, 'bad_arguments');
    assert.deepEqual(prompts, []);
    assert.deepEqual(reads, []);
  }
});

test('compact audit definition keeps the argument schema and returns an independent mutable copy', () => {
  const {agent} = isolatedAgent();
  const tool = valunTools(agent, {network: schemas.TESTNET, server: 'https://unused.invalid', compact: true}).find(tool => tool.name === NAME);
  assert.equal(tool.description, 'Audit a unified diff offline without executing code, joining or using the network.');
  assert.deepEqual(tool.parameters.properties.forbid_paths, {type: 'array', items: {type: 'string'}});
  tool.parameters.properties.forbid_paths.items.type = 'number';
  assert.equal(schemas.AUDIT_PATCH.parameters.properties.forbid_paths.items.type, 'string');
});
