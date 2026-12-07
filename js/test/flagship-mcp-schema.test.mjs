import test from 'node:test';
import assert from 'node:assert/strict';
import {FLAGSHIP_TOOL_NAMES, flagshipMcpTools, dispatchFlagshipMcpTool} from '../src/flagship_mcp.js';

const EXPECTED_TOOLS = ['valun_bond_check', 'valun_tab_verify', 'valun_coop_match', 'gitbills_audit_pr', 'gitbills_hunt'];
const EXPECTED_FLAGSHIP_NAMES = ['valun_bond_check', 'valun_tab_verify', 'valun_coop_match', 'gitbills_audit_pr', 'valun_status'];

test('flagship MCP exposes exact 5-tool schema definitions', () => {
  const tools = flagshipMcpTools();
  assert.equal(tools.length, 5);
  assert.deepEqual(tools.map(t => t.name), EXPECTED_TOOLS);
  assert.deepEqual([...FLAGSHIP_TOOL_NAMES], EXPECTED_FLAGSHIP_NAMES);
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, true);
  }
});

test('flagship MCP returns deterministic error envelopes on malformed arguments', async () => {
  const cases = [
    ['valun_bond_check', ['not-an-object'], 'bad_arguments', 'Arguments must be a JSON object.'],
    ['valun_bond_check', {mode: 'invalid'}, 'bad_arguments', 'mode must be gate or workflow'],
    ['valun_tab_verify', {mode: 'verify'}, 'bad_arguments', 'voucher is required for verify mode'],
    ['valun_tab_verify', {mode: 'challenge'}, 'bad_arguments', 'payee_handle is required for challenge mode'],
    ['valun_tab_verify', {mode: 'bogus'}, 'bad_arguments', 'mode must be verify, challenge, or claim_spend'],
    ['valun_coop_match', {members: 'not-an-array'}, 'bad_arguments', 'members must be an array'],
    ['nonexistent_tool', {}, 'unknown_tool', 'Unknown flagship tool: nonexistent_tool'],
  ];
  for (const [name, args, code, message] of cases) {
    const res = await dispatchFlagshipMcpTool(name, args);
    assert.equal(res.isError, true, `${name} should set isError=true`);
    assert.deepEqual(res.structuredContent, {error: code, message});
    assert.deepEqual(JSON.parse(res.content[0].text), {error: code, message});
  }
});
