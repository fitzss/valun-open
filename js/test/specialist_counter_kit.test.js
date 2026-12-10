import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  BLUEPRINTS,
  MAX_DELIVERY_BYTES,
  PROTOCOL,
  listBlueprints,
  rehearseBlueprint,
  showBlueprint,
} from '../../examples/gitbills-specialist-counter/specialist_counter_kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KIT_MJS = path.join(ROOT, 'examples/gitbills-specialist-counter/specialist_counter_kit.mjs');
const KIT_PY = path.join(ROOT, 'examples/gitbills-specialist-counter/specialist_counter_kit.py');

function runNodeCli(args) {
  return spawnSync(process.execPath, [KIT_MJS, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('CLI --list-blueprints returns all 4 blueprints deterministically', () => {
  const res = runNodeCli(['--list-blueprints', '--handle', 'alice-dev']);
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  assert.equal(data.protocol, PROTOCOL);
  assert.equal(data.handle, 'alice-dev');
  assert.equal(data.blueprints.length, 4);
  assert.deepEqual(
    data.blueprints.map((b) => b.id),
    ['fuzz-parity-24h', 'ci-repro-24h', 'mcp-schema-24h', 'patch-security-24h'],
  );
});

test('CLI --show-blueprint resolves both Issue #39 IDs and Python service slugs', () => {
  for (const id of ['fuzz-parity-24h', 'patch-security-24h', 'ci-repro-24h', 'mcp-schema-24h', 'differential-fuzz-50k', 'sarif']) {
    const res = runNodeCli(['--show-blueprint', id]);
    assert.equal(res.status, 0, `failed for ${id}: ${res.stdout}`);
    const data = JSON.parse(res.stdout);
    assert.equal(data.protocol, PROTOCOL);
    assert.equal(data.blueprint.sla_hours, 24);
  }
});

test('CLI --rehearse performs end-to-end cryptographic counter & presentment verification offline', () => {
  for (const bp of BLUEPRINTS) {
    const res = runNodeCli(['--rehearse', '--blueprint', bp.id, '--handle', 'alice-dev']);
    assert.equal(res.status, 0, `rehearsal failed for ${bp.id}: ${res.stdout}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.protocol, PROTOCOL);
    assert.equal(report.blueprint, bp.id);
    assert.equal(report.service_slug, bp.service_slug);
    assert.equal(report.verified.ok, true);
    assert.equal(report.verified.counter_verified, true);
    assert.equal(report.verified.presentment_verified, true);
    assert.ok(report.delivery_bytes > 0 && report.delivery_bytes <= MAX_DELIVERY_BYTES);

    // Deterministic payloads & verification across repeated runs (Schnorr nonces are randomized)
    const again = rehearseBlueprint(bp.id, { handle: 'alice-dev' });
    assert.deepEqual(again.counter.body, report.counter.body);
    assert.deepEqual(again.presentment.body, report.presentment.body);
    assert.equal(again.delivery_bytes, report.delivery_bytes);
    assert.equal(again.verified.ok, true);
    assert.equal(again.verified.counter_verified, true);
    assert.equal(again.verified.presentment_verified, true);
  }
});

test('CLI rejects unknown blueprints and invalid handles with exit code 2', () => {
  const badBp = runNodeCli(['--show-blueprint', 'nonexistent-blueprint']);
  assert.equal(badBp.status, 2);
  assert.equal(JSON.parse(badBp.stdout).error, 'unknown_blueprint');

  const badRehearse = runNodeCli(['--rehearse', '--blueprint', 'nope']);
  assert.equal(badRehearse.status, 2);
  assert.equal(JSON.parse(badRehearse.stdout).error, 'unknown_blueprint');

  for (const badHandle of ['ab', 'BadHandle', '1starts-digit', 'ergo-dev', 'a'.repeat(25)]) {
    const res = runNodeCli(['--list-blueprints', '--handle', badHandle]);
    assert.equal(res.status, 2, `should reject handle ${badHandle}`);
    assert.equal(JSON.parse(res.stdout).error, 'bad_arguments');
  }
});

test('Node.js blueprint catalog matches Python specialist_counter_kit.py definitions exactly', () => {
  const pyJson = execFileSync('python3', ['-B', KIT_PY, 'blueprints', '--handle', 'alice-dev', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const pyData = JSON.parse(pyJson);
  const jsData = listBlueprints({ handle: 'alice-dev' });
  assert.equal(jsData.blueprints.length, pyData.blueprints.length);

  for (let i = 0; i < pyData.blueprints.length; i += 1) {
    const pyBp = pyData.blueprints[i];
    const jsBp = jsData.blueprints[i];
    assert.equal(jsBp.specialty, pyBp.specialty);
    assert.equal(jsBp.service_slug, pyBp.service_slug);
    assert.equal(jsBp.title, pyBp.title);
    assert.equal(jsBp.recommended_credits, pyBp.recommended_credits);
    assert.equal(jsBp.sla_hours, pyBp.sla_hours);
    assert.equal(jsBp.deliverable, pyBp.deliverable);
    assert.equal(jsBp.buyer_fit, pyBp.buyer_fit);
  }
});
