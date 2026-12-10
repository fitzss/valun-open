import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { toGithubAnnotations, toJunitXml, toSarif } from '../src/audit_formats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const ADV_TOKENS = [
  ']]>',
  '<![CDATA[evil]]>',
  '&amp;&lt;&gt;"\'',
  '<script>alert(1)</script>',
  '\x00\x01\x07\x08\x0b\x0c\x1b[31mred\x1b[0m',
  '\x7f\x80\x85\x9f',
  '::error file=app.py,line=1::injected',
  '::warning::%0A%0D%25::set-output',
  'line1%0A::error::pwn%0D%25',
  '\ud7ff\ue000\ufffd\u{1f680}',
  '\u202eRTL\u202c',
  'a & b < c > d "e" \'f\'',
];

const ADV_PATHS = [
  '../../../etc/passwd',
  'C:\\Users\\admin\\..\\..\\secret.env',
  'd:/repo/src/./a/../b.py',
  '//server/share/repo/file.js',
  '/workspace/repo/src/main.py',
  'src/a\x00b/c\x1bd.py',
  'src/file with spaces & <xml>.py',
  'src/file%25%0A%0D.js',
  '',
];

const ADV_LINES = [null, -1, 0, 1, 42, 9007199254740991, 9007199254740992, true, 1.5, '10'];
const SEVERITIES = ['error', 'critical', 'high', 'warning', 'warn', 'medium', 'note', 'info', 'low', ''];

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s;
  };
}

function makeAdversarialReport(nextInt, count, offset) {
  const pick = (arr) => arr[nextInt() % arr.length];
  const findings = [];
  for (let i = 0; i < count; i += 1) {
    const t1 = pick(ADV_TOKENS);
    const t2 = pick(ADV_TOKENS);
    findings.push({
      rule_id: `fuzz/${(offset + i) % 19}/${t1.slice(0, 10)}`,
      severity: pick(SEVERITIES),
      message: `msg-${offset + i}: ${t1} | ${t2}`,
      path: pick(ADV_PATHS),
      line: pick(ADV_LINES),
      end_line: pick(ADV_LINES),
      remediation: `Fix ${t2}`,
    });
  }
  return {
    protocol: 'valun-harness-result/1',
    job_type: 'patch-audit',
    verdict: 'flagged',
    limitations: [`lim: ${pick(ADV_TOKENS)}`],
    patch_audit: {
      clean: false,
      findings,
      problems: [`malformed_${pick(ADV_TOKENS).slice(0, 6)} at line ${pick([0, 1, 77])}`],
      unsafe_paths: [pick(ADV_PATHS)],
      secret_findings: [`${pick(ADV_PATHS)}:12: ${pick(ADV_TOKENS).slice(0, 12)}`],
    },
  };
}

test('JS audit_formats fuzzes 25,000+ adversarial findings with valid SARIF 2.1.0, JUnit, and GitHub output', () => {
  const nextInt = lcg(20261203);
  let total = 0;
  for (let b = 0; b < 250; b += 1) {
    const report = makeAdversarialReport(nextInt, 100, b * 100);
    const ws = ['', '/workspace/repo', 'C:\\Users\\admin'][b % 3];
    const sarif = toSarif(report, { workspaceRoot: ws });
    const junit = toJunitXml(report, { workspaceRoot: ws });
    const gh = toGithubAnnotations(report, { workspaceRoot: ws });

    assert.equal(sarif.version, '2.1.0');
    const results = sarif.runs[0].results;
    total += results.length;
    assert.ok(junit.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(junit.endsWith('</testsuite>\n'));
    assert.ok(gh.summary.length <= 65535);
    for (const ann of gh.annotations) {
      assert.ok(Buffer.byteLength(ann.message, 'utf8') <= 65535);
      assert.ok(ann.title.length <= 255);
      assert.ok(ann.start_line >= 1 && ann.end_line >= ann.start_line);
    }
  }
  assert.ok(total >= 25000);
});

test('JS and Python audit_formats match byte-for-byte across 500 shared adversarial cases', () => {
  const nextInt = lcg(20261299);
  const cases = [];
  for (let i = 0; i < 500; i += 1) {
    cases.push({
      report: makeAdversarialReport(nextInt, 2, i * 2),
      workspaceRoot: ['', '/workspace/repo', 'C:\\Users\\admin'][i % 3],
    });
  }
  const pyCode = [
    'import json, sys, xml.etree.ElementTree as ET',
    `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'python', 'src'))})`,
    'from valun.audit_formats import to_sarif, to_junit_xml, to_github_annotations',
    'cases = json.loads(sys.stdin.buffer.read().decode("utf-8"))',
    'out = []',
    'for c in cases:',
    '    s = json.dumps(to_sarif(c["report"], workspace_root=c["workspaceRoot"]), ensure_ascii=False, separators=(",", ":"))',
    '    j = to_junit_xml(c["report"], workspace_root=c["workspaceRoot"])',
    '    ET.fromstring(j.encode("utf-8"))',
    '    g = json.dumps(to_github_annotations(c["report"], workspace_root=c["workspaceRoot"]), ensure_ascii=False, separators=(",", ":"))',
    '    out.append({"sarif": s, "junit": j, "github": g})',
    'sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8"))',
  ].join('\n');
  const pyBin = process.platform === 'win32' ? 'python' : 'python3';
  const pyEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  let pyOut;
  try {
    pyOut = JSON.parse(
      execFileSync(pyBin, ['-B', '-c', pyCode], {
        input: JSON.stringify(cases),
        encoding: 'utf8',
        env: pyEnv,
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
  assert.equal(pyOut.length, 500);
  for (let i = 0; i < 500; i += 1) {
    const { report, workspaceRoot } = cases[i];
    assert.equal(JSON.stringify(toSarif(report, { workspaceRoot })), pyOut[i].sarif, `SARIF mismatch #${i}`);
    assert.equal(toJunitXml(report, { workspaceRoot }), pyOut[i].junit, `JUnit mismatch #${i}`);
    assert.equal(JSON.stringify(toGithubAnnotations(report, { workspaceRoot })), pyOut[i].github, `GH mismatch #${i}`);
  }
});
