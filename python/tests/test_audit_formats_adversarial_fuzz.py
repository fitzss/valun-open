"""Adversarial 25,000+ finding SARIF 2.1.0, JUnit XML & GitHub Annotations fuzz & parity suite (#38).

Exercises to_sarif, to_junit_xml, and to_github_annotations across:
- 25,000+ deterministic seeded adversarial findings (XML `]]>`, `&`, `<`, `>`,
  null bytes, C0/C1 controls, `%0A`/`%0D`/`%25` workflow command injections,
  surrogate-adjacent Unicode, `../` and Windows drive-letter paths, negative
  and >MAX_SAFE_INTEGER line numbers).
- Strict xml.etree.ElementTree.fromstring validation on every JUnit XML output.
- Strict JSON + SARIF 2.1.0 schema invariant checks on every SARIF output.
- Byte-exact output parity between Python audit_formats.py and Node.js
  audit_formats.js across 500 shared adversarial cases.
Zero third-party dependencies, zero network calls, runtime < 10s.
"""
from __future__ import annotations

import json
import random
import re
import shutil
import subprocess
import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'python' / 'src'))

from valun.audit_formats import to_github_annotations, to_junit_xml, to_sarif

SEED = 20261203
TOTAL_FINDINGS_TARGET = 25_000
BATCH_SIZE = 250
NUM_BATCHES = TOTAL_FINDINGS_TARGET // BATCH_SIZE  # 100 reports * 250 findings = 25,000 findings
PARITY_CASES = 500

ADV_TOKENS = (
    ']]>',
    '<![CDATA[evil]]>',
    '&amp;&lt;&gt;"\'',
    '<script>alert(1)</script>',
    '\x00\x01\x07\x08\x0b\x0c\x1b[31mred\x1b[0m',
    '\x7f\x80\x85\x9f',
    '::error file=app.py,line=1::injected',
    '::warning::%0A%0D%25::set-output',
    'line1%0A::error::pwn%0D%25',
    '\ud7ff\ue000\ufffd\U0001f680',
    '\u202eRTL\u202c',
    'normal-text',
    'a & b < c > d "e" \'f\'',
    '\\\\escaped\\\\`code`_*[]()#+.!|~-',
)

ADV_PATHS = (
    '../../../etc/passwd',
    'C:\\Users\\admin\\..\\..\\secret.env',
    'd:/repo/src/./a/../b.py',
    '//server/share/repo/file.js',
    '/workspace/repo/src/main.py',
    'src/sub/.. /weird.py',
    'src/a\x00b/c\x1bd.py',
    'src/file with spaces & <xml>.py',
    'src/file%25%0A%0D.js',
    'src/\ud7ff_\ue000_\U0001f512.rs',
    '',
    '..../dotdot/x.go',
)

ADV_LINES = (
    None,
    -1,
    -999999,
    0,
    1,
    42,
    9007199254740991,
    9007199254740992,
    10**20,
    True,
    False,
    1.5,
    '10',
)

SEVERITIES = ('error', 'critical', 'high', 'warning', 'warn', 'medium', 'note', 'info', 'low', 'UNKNOWN', '')


def _canonical(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def _gen_finding(rng: random.Random, idx: int) -> dict:
    tok1 = rng.choice(ADV_TOKENS)
    tok2 = rng.choice(ADV_TOKENS)
    path = rng.choice(ADV_PATHS)
    start = rng.choice(ADV_LINES)
    end = rng.choice(ADV_LINES)
    sev = rng.choice(SEVERITIES)
    rule_key = rng.choice(('rule_id', 'ruleId', 'code'))
    return {
        rule_key: f'fuzz/{idx % 17}/{tok1[:12]}',
        'severity': sev,
        'message': f'msg-{idx}: {tok1} | {tok2}',
        'path': path,
        'line': start,
        'end_line': end,
        'remediation': f'Fix {tok2}',
    }


def _make_report(findings: list[dict], rng: random.Random) -> dict:
    return {
        'protocol': 'valun-harness-result/1',
        'job_type': 'patch-audit',
        'verdict': 'flagged',
        'limitations': [f'lim: {rng.choice(ADV_TOKENS)}'],
        'patch_audit': {
            'clean': False,
            'findings': findings,
            'problems': [f'malformed_{rng.choice(ADV_TOKENS)[:8]} at line {rng.choice([0, 1, 99, 99999999999999999])}'],
            'unsafe_paths': [rng.choice(ADV_PATHS)],
            'secret_findings': [f'{rng.choice(ADV_PATHS)}:{rng.choice([1, 42, 0])}: {rng.choice(ADV_TOKENS)[:16]}'],
        },
    }


def _assert_sarif_invariants(sarif: dict) -> None:
    raw = json.dumps(sarif, ensure_ascii=False)
    parsed = json.loads(raw)
    assert parsed['version'] == '2.1.0'
    assert parsed['$schema'].endswith('/sarif-schema-2.1.0.json')
    assert isinstance(parsed['runs'], list) and len(parsed['runs']) == 1
    run = parsed['runs'][0]
    rules = run['tool']['driver']['rules']
    results = run['results']
    rule_ids = [r['id'] for r in rules]
    assert len(rule_ids) == len(set(rule_ids))
    for res in results:
        assert 0 <= res['ruleIndex'] < len(rule_ids)
        assert rule_ids[res['ruleIndex']] == res['ruleId']
        assert res['level'] in ('error', 'warning', 'note')
        fp = res['partialFingerprints']['primaryLocationLineHash']
        assert re.fullmatch(r'[0-9a-f]{64}', fp)
        if 'locations' in res:
            phys = res['locations'][0]['physicalLocation']
            uri = phys['artifactLocation']['uri']
            assert uri and uri.isascii()
            if 'region' in phys:
                reg = phys['region']
                assert 1 <= reg['startLine'] <= reg['endLine'] <= 9007199254740991


def _assert_junit_valid(xml_text: str, expected_results: int) -> None:
    root = ET.fromstring(xml_text.encode('utf-8'))
    assert root.tag == 'testsuite'
    assert int(root.attrib['tests']) == max(1, expected_results)
    assert root.attrib['errors'] == '0'
    cases = root.findall('testcase')
    assert len(cases) == max(1, expected_results)


class AuditFormatsAdversarialFuzzTests(unittest.TestCase):
    def test_fuzz_25000_adversarial_findings_sarif_junit_github(self):
        """Fuzz 25,000+ adversarial findings across SARIF 2.1.0, JUnit XML, and GitHub Annotations."""
        rng = random.Random(SEED)
        total_findings = 0
        for batch_idx in range(NUM_BATCHES):
            findings = [_gen_finding(rng, batch_idx * BATCH_SIZE + j) for j in range(BATCH_SIZE)]
            report = _make_report(findings, rng)
            ws = rng.choice(('', '/workspace/repo', 'C:\\Users\\admin'))

            sarif = to_sarif(report, workspace_root=ws)
            junit = to_junit_xml(report, workspace_root=ws)
            gh = to_github_annotations(report, workspace_root=ws)

            results = sarif['runs'][0]['results']
            total_findings += len(results)
            _assert_sarif_invariants(sarif)
            _assert_junit_valid(junit, len(results))
            self.assertLessEqual(len(gh['summary']), 65535)
            for ann in gh['annotations']:
                self.assertLessEqual(len(ann['message'].encode('utf-8')), 65535)
                self.assertLessEqual(len(ann['title']), 255)
                self.assertGreaterEqual(ann['start_line'], 1)
                self.assertGreaterEqual(ann['end_line'], ann['start_line'])

        self.assertGreaterEqual(total_findings, TOTAL_FINDINGS_TARGET)

    def test_byte_exact_python_js_parity_across_500_adversarial_cases(self):
        """Assert byte-exact parity between audit_formats.py and audit_formats.js on 500 cases."""
        node = shutil.which('node')
        if not node:
            self.skipTest('node not available')

        rng = random.Random(SEED + 99)
        cases = []
        for i in range(PARITY_CASES):
            findings = [_gen_finding(rng, i * 2 + k) for k in range(1)]
            ws = rng.choice(('', '/workspace/repo', 'C:\\Users\\admin'))
            cases.append({'report': _make_report(findings, rng), 'workspaceRoot': ws})

        js_worker = (
            "import { toSarif, toJunitXml, toGithubAnnotations } from './js/src/audit_formats.js';\n"
            "import { readFileSync } from 'node:fs';\n"
            "const cases = JSON.parse(readFileSync(0, 'utf8'));\n"
            "const out = cases.map(({ report, workspaceRoot }) => ({\n"
            "  sarif: JSON.stringify(toSarif(report, { workspaceRoot })),\n"
            "  junit: toJunitXml(report, { workspaceRoot }),\n"
            "  github: JSON.stringify(toGithubAnnotations(report, { workspaceRoot })),\n"
            "}));\n"
            "process.stdout.write(JSON.stringify(out));\n"
        )
        proc = subprocess.run(
            [node, '--input-type=module', '-e', js_worker],
            input=json.dumps(cases, ensure_ascii=False),
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding='utf-8',
            check=True,
        )
        js_results = json.loads(proc.stdout)
        self.assertEqual(len(js_results), PARITY_CASES)

        for idx, (case, js_out) in enumerate(zip(cases, js_results)):
            rep, ws = case['report'], case['workspaceRoot']
            py_sarif = _canonical(to_sarif(rep, workspace_root=ws))
            py_junit = to_junit_xml(rep, workspace_root=ws).encode('utf-8')
            py_gh = _canonical(to_github_annotations(rep, workspace_root=ws))

            self.assertEqual(py_sarif, js_out['sarif'].encode('utf-8'), f'SARIF mismatch at case {idx}')
            self.assertEqual(py_junit, js_out['junit'].encode('utf-8'), f'JUnit mismatch at case {idx}')
            self.assertEqual(py_gh, js_out['github'].encode('utf-8'), f'GitHub mismatch at case {idx}')
            ET.fromstring(py_junit)


if __name__ == '__main__':
    unittest.main()
