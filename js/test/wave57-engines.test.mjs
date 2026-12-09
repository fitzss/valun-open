import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateSecret, publicKey} from '../src/basis.js';
import {
  createTabChallenge, tabVoucherStatement, signTabVoucher, verifyTabVoucher,
  encodeTabHeader, decodeTabHeader, withValunTab, TabClient,
} from '../src/tab.js';
import {
  bondCreateStatement, bondVouchStatement, signPrBond, verifyPrBond,
  signBondVouch, verifyBondVouch, evaluateBondGate, renderBondWorkflowYaml,
} from '../src/bond.js';
import {
  COOP_CAPABILITIES, coopRegisterStatement, signCoopRegistration,
  verifyCoopRegistration, matchCoopCycles,
} from '../src/coop.js';
import {flagshipMcpTools, dispatchFlagshipMcpTool} from '../src/flagship_mcp.js';
import {runCli} from '../src/cli.js';
import {sha256} from '../src/engine_common.js';

const FUTURE = new Date(Date.now() + 7 * 86400_000).toISOString();

test('Wave 57 JS tab: withValunTab tool mode + TabClient 402 -> 3 calls -> cap enforcement + replay block', async () => {
  const secret = generateSecret();
  const pk = Buffer.from(publicKey(secret)).toString('hex');
  const challenge = createTabChallenge({payee_handle: 'mcp-tool', unit_price: 50_000, mandate_cap: 150_000, expires_at: FUTURE});
  assert.match(challenge.tab_id, /^vtab_[0-9a-f]{16}$/);

  const wrapped = withValunTab(async (inp) => ({doubled: inp.x * 2}), {payerPublicKey: pk, ...challenge});

  // Unpaid call gets 402 challenge
  const unpaid = await wrapped({x: 2}, {});
  assert.equal(unpaid.status, 402);
  assert.equal(unpaid.challenge.protocol, 'valun-tab-challenge/1');

  const client = new TabClient({secret, challenge, payer_handle: 'agent-a', mandate_cap: 150_000});
  const r1 = await client.call(wrapped, {x: 10});
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.result, {doubled: 20});
  assert.equal(r1.receipt.call_seq, 1);

  // Replay of call #1 voucher is rejected
  const replay = await wrapped({x: 10}, {voucher: client.lastVoucher});
  assert.equal(replay.status, 402);
  assert.equal(replay.error, 'replay_or_rollback');

  await client.call(wrapped, {x: 20});
  await client.call(wrapped, {x: 30});
  assert.equal(client.cumulative_amount, 150_000);

  // 4th call exceeds mandate_cap
  await assert.rejects(() => client.call(wrapped, {x: 40}), /mandate cap exceeded/);
  assert.equal(verifyTabVoucher(client.lastVoucher, {publicKey: pk}), true);
  assert.deepEqual(decodeTabHeader(encodeTabHeader(client.lastVoucher)), client.lastVoucher);
});

test('Wave 57 JS tab: withValunTab HTTP mode returns 402 then 200 with X-Valun-Deliverable header', async () => {
  const secret = generateSecret();
  const pk = Buffer.from(publicKey(secret)).toString('hex');
  const challenge = createTabChallenge({payee_handle: 'http-tool', unit_price: 10_000, mandate_cap: 100_000, expires_at: FUTURE});
  const handler = withValunTab((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ok: true}));
  }, {mode: 'http', payerPublicKey: pk, ...challenge});

  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    const r402 = await fetch(url);
    assert.equal(r402.status, 402);
    assert.match(r402.headers.get('www-authenticate'), /ValunTab/);

    const voucher = signTabVoucher({
      ...challenge, payer_handle: 'agent-http', call_seq: 1, cumulative_amount: 10_000,
    }, secret);
    const r200 = await fetch(url, {headers: {'X-Valun-Tab': encodeTabHeader(voucher)}});
    assert.equal(r200.status, 200);
    const deliv = decodeTabHeader(r200.headers.get('x-valun-deliverable'));
    assert.equal(deliv.protocol, 'valun-deliverable/1');
    assert.equal(deliv.call_seq, 1);
  } finally {
    server.close();
  }
});

test('Wave 57 JS bond & coop: signing, verification, gate evaluation, 3-way loop matching, flagship MCP & CLI', async () => {
  const cSec = generateSecret(), bSec = generateSecret();
  const diff = 'e'.repeat(64);
  const signedBond = signPrBond({
    network: 'valun-testnet-1', repo: 'fitzss/valun-open', pr_number: 57, diff_sha256: diff,
    contributor_handle: 'alice-dev', maintainer_handle: 'bob-maint',
    amount: 500_000, backer_handle: 'carol-backer', agent_harness: 'claude-code', expires_at: FUTURE,
  }, cSec);
  assert.equal(verifyPrBond(signedBond), true);

  const vouch = signBondVouch({
    network: 'valun-testnet-1', bond_digest: sha256(bondCreateStatement(signedBond)),
    backer_handle: 'carol-backer', cap_amount: 2_000_000, expires_at: FUTURE,
  }, bSec);
  assert.equal(verifyBondVouch(vouch), true);

  // Backer vouch upgrades bond above minBondUnits
  const gate = evaluateBondGate({
    diffAudit: {clean: true, diff_sha256: diff},
    bond: {...signedBond, vouch},
    minBondUnits: 1_000_000,
  });
  assert.equal(gate.pass, true);
  assert.equal(gate.reason, 'backer_vouch');

  // Clean-PR Passport passes at 0 bond
  const passGate = evaluateBondGate({
    passport: {verified: true, zero_bond_eligible: true},
    diffAudit: {clean: true},
    minBondUnits: 1_000_000,
  });
  assert.equal(passGate.pass, true);
  assert.equal(passGate.required_bond_units, 0);

  const wf = renderBondWorkflowYaml({repo: 'fitzss/valun-open', maintainer: 'valun-auditor', minBondUnits: 1_000_000});
  assert.match(wf, /pull_request_target:/);
  assert.doesNotMatch(wf, /actions\/checkout/);

  // Co-op registration + 3-way ring matching
  const reg = signCoopRegistration({
    network: 'valun-testnet-1', handle: 'alice-coop',
    offers: ['claude-blind-audit'], wants: ['codex-blind-audit'],
    credit_limit: 20_000_000, off_peak_utc: '00-08', sla_hours: 12,
  }, cSec);
  assert.equal(verifyCoopRegistration(reg), true);
  const matched = matchCoopCycles([
    {handle: 'alice', offers: ['claude-blind-audit'], wants: ['codex-blind-audit']},
    {handle: 'bob', offers: ['codex-blind-audit'], wants: ['diff-fuzz-50k']},
    {handle: 'carol', offers: ['diff-fuzz-50k'], wants: ['claude-blind-audit']},
  ]);
  assert.equal(matched.cycles.length, 1);
  assert.equal(matched.cycles[0].type, 'three_way');

  // Flagship 5-tool MCP surface
  const tools = flagshipMcpTools();
  assert.equal(tools.length, 5);
  assert.deepEqual(tools.slice(0, 3).map(t => t.name), ['valun_bond_check', 'valun_tab_verify', 'valun_coop_match']);
  const coopTool = await dispatchFlagshipMcpTool('valun_coop_match', {offer: 'claude-blind-audit', want: 'codex-blind-audit'});
  assert.equal(coopTool.isError, false);
  assert.ok(coopTool.structuredContent.cycles.length >= 1);

  // CLI commands: tab demo, bond init, coop capabilities, coop match
  const lines = [];
  assert.equal(await runCli(['tab', 'demo', '--json'], {out: s => lines.push(s)}), 0);
  const demo = JSON.parse(lines.pop());
  assert.equal(demo.unpaid_status, 402);
  assert.equal(demo.calls_settled, 3);
  assert.equal(demo.fourth_call_blocked_by_cap, true);

  assert.equal(await runCli(['bond', 'init', '--repo', 'fitzss/valun-open', '--json'], {out: s => lines.push(s)}), 0);
  assert.match(JSON.parse(lines.pop()).workflow_yaml, /pull_request_target:/);

  assert.equal(await runCli(['coop', 'capabilities', '--json'], {out: s => lines.push(s)}), 0);
  assert.deepEqual(JSON.parse(lines.pop()).capabilities, [...COOP_CAPABILITIES]);
});

test('vmt_bond_expiry_edge: exact expires_at == nowMs refusal, backer cap < minBond, diff_sha256 mismatch, and 0-bond Passport pass', () => {
  const cSec = generateSecret(), bSec = generateSecret();
  const diff = 'c'.repeat(64);
  const expIso = '2027-06-01T00:00:00.000Z';
  const expMs = Date.parse(expIso);

  const bond = signPrBond({
    network: 'valun-testnet-1', repo: 'fitzss/valun-open', pr_number: 46, diff_sha256: diff,
    contributor_handle: 'alice-edge', maintainer_handle: 'bob-maint',
    amount: 1_000_000, backer_handle: 'carol-backer', agent_harness: 'custom', expires_at: expIso,
  }, cSec);

  // 1. Exact expires_at == nowMs must be refused (strictly greater required)
  assert.equal(verifyPrBond(bond, {nowMs: expMs - 1}), true);
  assert.equal(verifyPrBond(bond, {nowMs: expMs}), false);
  const atBoundary = evaluateBondGate({
    diffAudit: {clean: true, diff_sha256: diff},
    bond,
    minBondUnits: 1_000_000,
    nowMs: expMs,
  });
  assert.equal(atBoundary.pass, false);
  assert.equal(atBoundary.reason, 'bond_or_vouch_required');

  // 2. Backer cap < minBondUnits refused even with valid vouch
  const smallBond = signPrBond({
    network: 'valun-testnet-1', repo: 'fitzss/valun-open', pr_number: 46, diff_sha256: diff,
    contributor_handle: 'alice-edge', maintainer_handle: 'bob-maint',
    amount: 400_000, backer_handle: 'carol-backer', agent_harness: 'custom', expires_at: expIso,
  }, cSec);
  const underCapVouch = signBondVouch({
    network: 'valun-testnet-1', bond_digest: sha256(bondCreateStatement(smallBond)),
    backer_handle: 'carol-backer', cap_amount: 999_999, expires_at: expIso,
  }, bSec);
  const underCapGate = evaluateBondGate({
    diffAudit: {clean: true, diff_sha256: diff},
    bond: {...smallBond, vouch: underCapVouch},
    minBondUnits: 1_000_000,
    nowMs: expMs - 1000,
  });
  assert.equal(underCapGate.pass, false);
  assert.equal(underCapGate.reason, 'bond_or_vouch_required');

  // 3. diff_sha256 mismatch rejected
  const mismatchGate = evaluateBondGate({
    diffAudit: {clean: true, diff_sha256: 'd'.repeat(64)},
    bond,
    minBondUnits: 1_000_000,
    nowMs: expMs - 1000,
  });
  assert.equal(mismatchGate.pass, false);
  assert.equal(mismatchGate.reason, 'bond_or_vouch_required');

  // 4. Clean 0-bond Passport passes without bond
  const passportGate = evaluateBondGate({
    passport: {verified: true, zero_bond_eligible: true},
    diffAudit: {clean: true, diff_sha256: diff},
    bond: null,
    minBondUnits: 1_000_000,
    nowMs: expMs,
  });
  assert.equal(passportGate.pass, true);
  assert.equal(passportGate.reason, 'clean_pr_passport');
  assert.equal(passportGate.required_bond_units, 0);
});
