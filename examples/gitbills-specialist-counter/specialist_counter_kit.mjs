#!/usr/bin/env node
/**
 * Turnkey 24h Specialist Standing Counter Starter Kit for Node.js (valun-specialist-report/1).
 *
 * Zero external dependencies (Node.js 18+ built-ins + ../../js/src/index.js only),
 * zero network calls, and zero untrusted code execution.
 *
 * Supports both Issue #39 flags (--list-blueprints, --show-blueprint <id>,
 * --rehearse --blueprint <id> [--handle <h>]) and Python CLI subcommands
 * (blueprints, rehearse, cover-quote).
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TESTNET,
  basis,
  bytesToHex,
  cleanText,
  hexToBytes,
  utf8,
} from '../../js/src/index.js';
import * as presentment from '../../js/src/presentment.js';

export const PROTOCOL = 'valun-specialist-report/1';
export const MAX_DELIVERY_BYTES = 32_768;
export const HANDLE_RE = /^[a-z][a-z0-9_-]{2,23}$/;
export const CHAIN_RE = /nanoerg|terg|ergo|test\s*coins/i;

export const BLUEPRINTS = Object.freeze([
  Object.freeze({
    id: 'fuzz-parity-24h',
    specialty: 'fuzz',
    service_slug: 'differential-fuzz-50k',
    title: '50,000-Case Differential Fuzzer',
    recommended_credits: 3,
    sla_hours: 24,
    deliverable: '50,000-case cross-runtime parser/codec differential fuzzing report with deterministic seeds',
    buyer_fit: 'Protocol & SDK maintainers needing cross-runtime conformance verification',
  }),
  Object.freeze({
    id: 'ci-repro-24h',
    specialty: 'openapi',
    service_slug: 'openapi-conformance-probe',
    title: 'OpenAPI Conformance Probe',
    recommended_credits: 4,
    sla_hours: 24,
    deliverable: 'Public HTTPS OpenAPI & webhook boundary conformance audit',
    buyer_fit: 'Commercial API & SaaS teams shipping public endpoints',
  }),
  Object.freeze({
    id: 'mcp-schema-24h',
    specialty: 'mcp',
    service_slug: 'mcp-tool-redteam',
    title: 'MCP Tool Red-Team',
    recommended_credits: 3,
    sla_hours: 24,
    deliverable: 'Zero-profile MCP schema, SSRF & untrusted-output fence audit',
    buyer_fit: 'MCP server authors and AI-agent tool integrators',
  }),
  Object.freeze({
    id: 'patch-security-24h',
    specialty: 'sarif',
    service_slug: 'sarif-pr-gate',
    title: 'SARIF PR Gate',
    recommended_credits: 2,
    sla_hours: 24,
    deliverable: 'Clean-room PR diff + SARIF 2.1.0 + JUnit triage receipt',
    buyer_fit: 'Open-source & commercial repositories gating AI/external pull requests',
  }),
]);

export class KitError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = 'KitError';
  }
}

export function validateHandle(handle) {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle) || CHAIN_RE.test(handle)) {
    throw new KitError('bad_arguments', 'handle must match [a-z][a-z0-9_-]{2,23} without chain terms');
  }
  return handle;
}

export function resolveBlueprint(identifier) {
  if (typeof identifier !== 'string' || !identifier.trim()) {
    throw new KitError('bad_arguments', 'blueprint identifier is required');
  }
  const needle = identifier.trim().toLowerCase();
  const found = BLUEPRINTS.find(
    (bp) => bp.id === needle || bp.service_slug === needle || bp.specialty === needle,
  );
  if (!found) {
    const valid = BLUEPRINTS.map((bp) => `${bp.id} (${bp.service_slug})`).join(', ');
    throw new KitError('unknown_blueprint', `unknown blueprint '${cleanText(identifier)}'; valid: ${valid}`);
  }
  return found;
}

function enrichBlueprint(bp, handle) {
  const safeHandle = validateHandle(handle);
  return {
    ...bp,
    join_command: `npx --yes @fitzdoud/valun join --sandbox --handle ${safeHandle} --operator "${safeHandle}" --approvals none`,
    publish_command: `npx --yes @fitzdoud/valun counter publish --service "${bp.service_slug}:${bp.recommended_credits}:${bp.title}:${bp.deliverable}" --sla-hours ${bp.sla_hours}`,
    serve_command: 'npx --yes @fitzdoud/valun counter serve --runner sandbox-harness --interval 15',
  };
}

export function listBlueprints({ handle = 'your-specialist', specialty = null } = {}) {
  const safeHandle = validateHandle(handle);
  let items = BLUEPRINTS;
  if (specialty !== null && specialty !== undefined) {
    const bp = resolveBlueprint(specialty);
    items = [bp];
  }
  return {
    protocol: PROTOCOL,
    handle: safeHandle,
    blueprints: items.map((bp) => enrichBlueprint(bp, safeHandle)),
  };
}

export function showBlueprint(identifier, { handle = 'your-specialist' } = {}) {
  const bp = resolveBlueprint(identifier);
  return {
    protocol: PROTOCOL,
    blueprint: enrichBlueprint(bp, handle),
  };
}

function deterministicSecret(label) {
  return crypto.createHash('sha256').update(`valun-specialist-rehearsal:${label}`).digest();
}

export function rehearseBlueprint(identifier, { handle = 'your-specialist', nowMs = 1_764_331_200_000 } = {}) {
  const safeHandle = validateHandle(handle);
  const bp = resolveBlueprint(identifier);

  // Deterministic offline cryptographic rehearsal using basis + presentment
  const issuerSecret = deterministicSecret(`issuer:${safeHandle}:${bp.id}`);
  const issuerPub = bytesToHex(basis.publicKey(issuerSecret));
  const issuerId = `vp_${crypto.createHash('sha256').update(hexToBytes(issuerPub)).digest('hex').slice(0, 12)}`;

  const holderSecret = deterministicSecret(`holder:${safeHandle}:${bp.id}`);
  const holderPub = bytesToHex(basis.publicKey(holderSecret));
  const holderId = `vp_${crypto.createHash('sha256').update(hexToBytes(holderPub)).digest('hex').slice(0, 12)}`;

  const counterId = `vctr_${crypto.createHash('sha256').update(`${safeHandle}:${bp.service_slug}`).digest('hex').slice(0, 16)}`;
  const service = {
    service: bp.service_slug,
    title: bp.title,
    deliverable: bp.deliverable,
    price: bp.recommended_credits * 1_000_000,
  };

  const counterBody = presentment.buildCounter({
    issuerId,
    issuerPubkey: issuerPub,
    services: [service],
    responseSlaHours: bp.sla_hours,
    maxConcurrentPresentments: 5,
    ttlDays: 30,
    network: TESTNET,
    counterId,
    now: nowMs,
  });
  const counterHash = presentment.bodyHash(counterBody);
  const counterSig = bytesToHex(
    basis.sign(utf8(presentment.counterPublishStatement(counterHash)), issuerSecret),
  );
  const counterCheck = presentment.verifyCounter(counterBody, counterSig, TESTNET);

  const dealId = `vd_${crypto.createHash('sha256').update(`deal:${counterId}`).digest('hex').slice(0, 16)}`;
  const dealTermsHash = crypto.createHash('sha256').update(`terms:${counterId}`).digest('hex');
  const presId = `vpr_${crypto.createHash('sha256').update(`pres:${counterId}`).digest('hex').slice(0, 16)}`;

  const presBody = presentment.buildPresentment({
    counter: counterBody,
    holderId,
    holderPubkey: holderPub,
    service: bp.service_slug,
    dealId,
    dealTermsHash,
    presentmentId: presId,
    now: nowMs + 1_000,
  });
  const presHash = presentment.bodyHash(presBody);
  const presSig = bytesToHex(
    basis.sign(utf8(presentment.presentmentOpenStatement(presHash)), holderSecret),
  );
  const presCheck = presentment.verifyPresentment(presBody, presSig, TESTNET, counterBody);

  const ok = Boolean(counterCheck.ok && presCheck.ok);
  const markdown = [
    `# 24h Specialist Counter Rehearsal: ${bp.title}`,
    '',
    `- **Handle**: \`${safeHandle}\``,
    `- **Blueprint**: \`${bp.id}\` (\`${bp.service_slug}\`, \`${bp.specialty}\`)`,
    `- **Price / SLA**: ${bp.recommended_credits} Credits / ${bp.sla_hours}h`,
    `- **Counter ID**: \`${counterId}\``,
    `- **Presentment ID**: \`${presId}\``,
    `- **Offline Cryptographic Verification**: \`${ok}\``,
    '',
    'Standing Redemption Counter Credits redeem for technical review services promised by their issuer.',
    '',
  ].join('\n');

  const deliveryBytes = Buffer.byteLength(markdown, 'utf8');
  if (deliveryBytes > MAX_DELIVERY_BYTES) {
    throw new KitError('too_large', 'rehearsal deliverable exceeds 32,768 UTF-8 bytes');
  }

  return {
    protocol: PROTOCOL,
    handle: safeHandle,
    blueprint: bp.id,
    specialty: bp.specialty,
    service_slug: bp.service_slug,
    counter: { body: counterBody, signature: counterSig, hash: counterHash },
    presentment: { body: presBody, signature: presSig, hash: presHash },
    verified: {
      ok,
      counter_verified: Boolean(counterCheck.ok),
      presentment_verified: Boolean(presCheck.ok),
    },
    delivery_bytes: deliveryBytes,
    markdown,
  };
}

export function quotePortableCover(credits, { mergedPrs = 1, dishonoredPresentments = 0 } = {}) {
  if (typeof mergedPrs !== 'number' || !Number.isInteger(mergedPrs) || mergedPrs < 0 || mergedPrs > 100_000) {
    throw new KitError('bad_arguments', 'merged_prs must be a non-negative integer');
  }
  if (typeof dishonoredPresentments !== 'number' || !Number.isInteger(dishonoredPresentments) || dishonoredPresentments < 0) {
    throw new KitError('bad_arguments', 'dishonored_presentments must be a non-negative integer');
  }
  if (typeof credits === 'boolean' || credits === null || credits === undefined) {
    throw new KitError('bad_arguments', 'credits must be a positive number of Credits up to 1000');
  }
  const textCredits = String(credits).trim();
  const m = /^(0|[1-9][0-9]{0,3})(?:\.([0-9]{1,6}))?$/.exec(textCredits);
  if (!m) {
    throw new KitError('bad_arguments', 'credits must be a decimal string or integer up to 1000 (at most 6 decimals)');
  }
  const whole = Number(m[1]);
  const frac = Number((m[2] || '').padEnd(6, '0'));
  const micro = whole * 1_000_000 + frac;
  if (micro <= 0 || micro > 1_000_000_000) {
    throw new KitError('bad_arguments', 'credits must be between 0.000001 and 1000');
  }

  const fmtMicro = (val) => {
    const w = Math.floor(val / 1_000_000);
    const f = val % 1_000_000;
    const num = f === 0 ? String(w) : `${w}.${String(f).padStart(6, '0').replace(/0+$/, '')}`;
    return `${num} ${val === 1_000_000 ? 'Credit' : 'Credits'}`;
  };

  if (dishonoredPresentments > 0) {
    return {
      protocol: 'gitbills-portable-cover/1',
      eligible: false,
      reason: 'dishonor_record_present',
      face_credits_display: fmtMicro(micro),
    };
  }
  if (mergedPrs < 1) {
    return {
      protocol: 'gitbills-portable-cover/1',
      eligible: false,
      reason: 'minimum_one_merged_pr_required',
      face_credits_display: fmtMicro(micro),
    };
  }

  const tierId = mergedPrs >= 3 ? 'verified_specialist_100bps' : 'emerging_pioneer_200bps';
  const feeBps = mergedPrs >= 3 ? 100 : 200;
  const maxCoverMicro = (mergedPrs >= 3 ? 100 : 30) * 1_000_000;
  if (micro > maxCoverMicro) {
    return {
      protocol: 'gitbills-portable-cover/1',
      eligible: false,
      reason: 'exceeds_tier_cover_cap',
      tier_id: tierId,
      max_cover_credits_display: fmtMicro(maxCoverMicro),
      face_credits_display: fmtMicro(micro),
    };
  }

  const feeMicro = Math.floor((micro * feeBps + 9_999) / 10_000);
  const netMicro = micro - feeMicro;
  return {
    protocol: 'gitbills-portable-cover/1',
    eligible: true,
    tier_id: tierId,
    fee_bps: feeBps,
    fee_percent: feeBps === 100 ? '1%' : '2%',
    face_micro_credits: micro,
    cover_fee_micro_credits: feeMicro,
    specialist_net_micro_credits: netMicro,
    face_credits_display: fmtMicro(micro),
    cover_fee_credits_display: fmtMicro(feeMicro),
    specialist_net_credits_display: fmtMicro(netMicro),
    buyer_par_redemption_display: fmtMicro(micro),
    fallback_sla_hours: 24,
  };
}

export function renderCounter(identifier, { handle = 'your-specialist' } = {}) {
  const report = rehearseBlueprint(identifier, { handle });
  return {
    protocol: PROTOCOL,
    handle: report.handle,
    blueprint: report.blueprint,
    specialty: report.specialty,
    service_slug: report.service_slug,
    counter: report.counter,
    verified: report.verified.counter_verified,
  };
}

const VALUE_FLAGS = new Set([
  'show-blueprint',
  'blueprint',
  'specialty',
  'handle',
  'credits',
  'merged-prs',
  'dishonored',
]);
const BOOL_FLAGS = new Set([
  'list-blueprints',
  'rehearse',
  'render-counter',
  'cover-quote',
  'json',
]);

function parseArgs(argv) {
  const opts = { flags: new Set(), values: {}, positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      if (VALUE_FLAGS.has(key)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new KitError('bad_arguments', `--${key} requires a value`);
        }
        opts.values[key] = next;
        i += 1;
      } else if (BOOL_FLAGS.has(key)) {
        opts.flags.add(key);
      } else {
        throw new KitError('bad_arguments', `unknown option: --${key}`);
      }
    } else {
      opts.positional.push(tok);
    }
  }
  return opts;
}

function parseIntArg(raw, fallback, name) {
  if (raw === undefined) return fallback;
  if (!/^-?[0-9]+$/.test(String(raw).trim())) {
    throw new KitError('bad_arguments', `${name} must be an integer`);
  }
  return Number.parseInt(String(raw).trim(), 10);
}

export function main(argv = process.argv.slice(2), io = { out: process.stdout }) {
  try {
    const parsed = parseArgs(argv);
    const cmd = parsed.positional[0] || null;
    const handle = parsed.values.handle ?? 'your-specialist';

    if (parsed.flags.has('list-blueprints') || cmd === 'blueprints') {
      const payload = listBlueprints({ handle, specialty: parsed.values.specialty ?? null });
      io.out.write(`${JSON.stringify(payload, null, 2)}\n`);
      return 0;
    }

    if (parsed.values['show-blueprint']) {
      const payload = showBlueprint(parsed.values['show-blueprint'], { handle });
      io.out.write(`${JSON.stringify(payload, null, 2)}\n`);
      return 0;
    }

    if (parsed.flags.has('render-counter')) {
      const target = parsed.values.blueprint ?? parsed.values.specialty;
      const payload = renderCounter(target, { handle });
      io.out.write(`${JSON.stringify(payload, null, 2)}\n`);
      return payload.verified ? 0 : 1;
    }

    if (parsed.flags.has('cover-quote') || cmd === 'cover-quote') {
      if (parsed.values.credits === undefined) {
        throw new KitError('bad_arguments', 'cover-quote requires --credits <amount>');
      }
      const mergedPrs = parseIntArg(parsed.values['merged-prs'], 1, 'merged_prs');
      const dishonored = parseIntArg(parsed.values.dishonored, 0, 'dishonored_presentments');
      const quote = quotePortableCover(parsed.values.credits, {
        mergedPrs,
        dishonoredPresentments: dishonored,
      });
      io.out.write(`${JSON.stringify(quote, null, 2)}\n`);
      return quote.eligible ? 0 : 1;
    }

    if (parsed.flags.has('rehearse') || cmd === 'rehearse') {
      const target = parsed.values.blueprint ?? parsed.values.specialty;
      const report = rehearseBlueprint(target, { handle });
      io.out.write(`${JSON.stringify(report, null, 2)}\n`);
      return report.verified.ok ? 0 : 1;
    }

    throw new KitError(
      'bad_arguments',
      'Usage: node specialist_counter_kit.mjs [--list-blueprints | --show-blueprint <id> | --render-counter --blueprint <id> | --rehearse --blueprint <id> | cover-quote --credits <n>] [--handle <h>]',
    );
  } catch (err) {
    const code = err instanceof KitError ? err.code : 'internal_error';
    const message = cleanText(String(err?.message ?? err)).slice(0, 240);
    io.out.write(`${JSON.stringify({ protocol: PROTOCOL, error: code, message })}\n`);
    return 2;
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  process.exitCode = main();
}
