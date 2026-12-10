"""50,000-case deterministic differential fuzz suite for all gitbills_mcp tools (#37).

Exercises all zero-profile gitbills_mcp tools across Python (gitbills_mcp.py) and
Node.js (gitbills_mcp.js) with zero network calls and runtime < 12s:
- Seeded random.Random(20261203) generator covering malformed envelopes, SSRF/URL
  edge cases (127.0.0.1, decimal/hex IPv4, IPv6 [::1], userinfo @, non-HTTPS),
  oversized payloads, scientific floats, Unicode/bidi/control chars, and mock HTTP
  snapshots.
- Cross-runtime parity check asserting identical isError, structuredContent.error,
  and byte-exact content[0].text between Python and Node.js across 500 shared cases.
"""
from __future__ import annotations

import io
import json
import os
import random
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'python' / 'src'))

from valun import gitbills_mcp as m

SEED = 20261203
TOTAL_CASES = int(os.environ.get('VALUN_FUZZ_CASES', '50000'))
PARITY_CASES = 500
BASE = 'https://gitbills.com'
NOW_MS = 1_764_331_201_000

ALL_TOOLS = (
    'gitbills_hunt',
    'gitbills_audit_pr',
    'gitbills_repo_scan',
    'gitbills_leaderboard',
    'gitbills_scout',
    'gitbills_combine',
    'gitbills_specialists',
    'gitbills_probe_preview',
    'gitbills_xray',
)

ADV_URLS = (
    'http://127.0.0.1/api',
    'https://127.0.0.1/api',
    'https://2130706433/api',
    'https://0x7f000001/api',
    'https://[::1]/api',
    'https://[::ffff:127.0.0.1]/api',
    'https://user:pass@example.com/api',
    'https://evil.com@example.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'ftp://example.com/file',
    'https://localhost:8080/health',
    'https://169.254.169.254/latest/meta-data/',
    'https://api.example.com/v1/items',
    '',
    'https://' + 'a' * 300 + '.example.com',
)

ADV_REPOS = (
    'acme/demo',
    'fitzss/valun-open',
    '../evil',
    'owner/..',
    'owner/.',
    'owner/repo?x=1',
    'owner/repo#1',
    'owner/repo\n',
    'owner/repo\x00',
    'a' * 45 + '/b',
    'a/' + 'b' * 110,
    'Acme/K\u0130te',
    '',
    123,
    None,
    ['a/b'],
)

ADV_HANDLES = (
    'alice-dev',
    'scout_1',
    'ab',
    '1abc',
    'BadHandle',
    'a' * 25,
    'ok\n',
    'ok&x=1',
    '../x',
    '\u202ealice',
    '',
    42,
    None,
)

ADV_NUMBERS = (0, 1, 20, 50, 51, -1, 1e3, 1e30, 1.5, True, False, '1e3', '0.5', '-1', '9999999999999', '', None)
ADV_DIFFS = (
    '',
    'not a diff',
    'diff --git a/x.py b/x.py\n--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-a\n+b\n',
    'diff --git a/.env b/.env\nnew file mode 100644\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+KEY=sk_live_EXAMPLE0123456789abcdef\n',
    'x' * (m.MAX_DIFF_BYTES + 16),
    123,
    None,
)


class _MockResponse:
    def __init__(self, payload: bytes, status: int = 200, url: str = BASE):
        self._buf = io.BytesIO(payload)
        self.status = status
        self._url = url
        self.headers = {'content-type': 'application/json'}

    def geturl(self):
        return self._url

    def read(self, n=-1):
        return self._buf.read(n)

    def close(self):
        self._buf.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


def _mock_opener_for(spec: dict):
    status = spec.get('status', 200)
    raw = spec.get('raw', '{}').encode('utf-8')

    def opener(req, timeout=10):
        return _MockResponse(raw, status=status, url=req.full_url)

    return opener


def _gen_case(rng: random.Random, idx: int) -> tuple[str, object, str, dict]:
    tool = ALL_TOOLS[idx % len(ALL_TOOLS)] if idx % 19 != 0 else rng.choice(('unknown_tool', '', 'gitbills_nope'))
    base_url = BASE if idx % 13 != 0 else rng.choice(ADV_URLS[:10])
    resp_spec = rng.choice((
        {'status': 200, 'raw': '{}'},
        {'status': 200, 'raw': '{"bills":[],"counters":[]}'},
        {'status': 500, 'raw': '{"error":"boom"}'},
        {'status': 200, 'raw': 'not-json'},
    ))

    # 20% malformed non-dict arguments
    if idx % 5 == 0:
        args = rng.choice((None, [], True, False, 0, 'bad', {'__extra__': 1, 'repo': 'acme/demo'}))
        return tool, args, base_url, resp_spec

    if tool == 'gitbills_hunt':
        args = {'repo': rng.choice(ADV_REPOS), 'min_credits': rng.choice(ADV_NUMBERS), 'limit': rng.choice(ADV_NUMBERS)}
    elif tool == 'gitbills_audit_pr':
        if idx % 2 == 0:
            args = {'diff': rng.choice(ADV_DIFFS)}
        else:
            args = {'pr': rng.choice(('acme/demo#1', 'acme/demo#0', '../a#1', 'bad', 123, ''))}
    elif tool == 'gitbills_repo_scan':
        args = {'repo': rng.choice(ADV_REPOS)}
    elif tool == 'gitbills_leaderboard':
        args = {'limit': rng.choice(ADV_NUMBERS), 'include_operator': rng.choice((True, False, 'yes', 1))}
    elif tool == 'gitbills_scout':
        args = {'repo': rng.choice(ADV_REPOS), 'ref': rng.choice(ADV_HANDLES)}
    elif tool == 'gitbills_combine':
        args = {'handle': rng.choice(ADV_HANDLES), 'ref': rng.choice(ADV_HANDLES)}
    elif tool == 'gitbills_specialists':
        args = {
            'specialty': rng.choice(('fuzz', 'openapi', 'mcp', 'sarif', 'Fuzz', 'bad', '', 123)),
            'ref': rng.choice(ADV_HANDLES),
        }
    elif tool == 'gitbills_probe_preview':
        args = {
            'target_kind': rng.choice(('openapi', 'mcp', 'webhook', 'https', 'bad', '')),
            'target_url': rng.choice(ADV_URLS),
            'spec_snippet': rng.choice(('', '{"openapi":"3.1.0","paths":{}}', 'not json', '\x00\x1b[31m')),
        }
    elif tool == 'gitbills_xray':
        if idx % 2 == 0:
            args = {
                'manifest_kind': rng.choice(('package_json', 'pyproject_toml', 'mcp_tools', 'bad', '')),
                'manifest_text': rng.choice(('', '{"name":"demo","dependencies":{}}', '{bad', '\x00')),
            }
        else:
            args = {'repo': rng.choice(ADV_REPOS)}
    else:
        args = {}
    return tool, args, base_url, resp_spec


class GitbillsMcpDifferentialFuzzTests(unittest.TestCase):
    def test_50000_case_seeded_fuzz_all_gitbills_mcp_tools(self):
        """Run 50,000 deterministic adversarial cases across all gitbills_mcp tools with zero crashes."""
        rng = random.Random(SEED)
        seen_tools = set()
        error_count = 0
        ok_count = 0

        for idx in range(TOTAL_CASES):
            tool, args, base_url, resp_spec = _gen_case(rng, idx)
            res = m.dispatch_gitbills_mcp_tool(
                tool,
                args,
                base_url=base_url,
                now_ms=NOW_MS,
                opener=_mock_opener_for(resp_spec),
            )
            self.assertIsInstance(res, dict)
            self.assertIsInstance(res.get('isError'), bool)
            content = res.get('content')
            self.assertIsInstance(content, list)
            self.assertEqual(len(content), 1)
            self.assertEqual(content[0].get('type'), 'text')
            self.assertIsInstance(content[0].get('text'), str)
            sc = res.get('structuredContent')
            self.assertIsInstance(sc, dict)
            if res['isError']:
                error_count += 1
                self.assertIn(sc.get('error'), m.ERRORS)
            else:
                ok_count += 1
            if tool in ALL_TOOLS:
                seen_tools.add(tool)

        self.assertEqual(seen_tools, set(ALL_TOOLS))
        self.assertGreater(error_count, TOTAL_CASES // 5)
        self.assertGreater(ok_count, TOTAL_CASES // 100)

    def test_cross_runtime_python_js_parity_across_500_shared_adversarial_cases(self):
        """Assert identical isError, error codes, and JSON payloads between Python and Node.js."""
        node = shutil.which('node')
        if not node:
            self.skipTest('node not available')

        rng = random.Random(SEED + 7)
        cases = []
        for idx in range(PARITY_CASES):
            tool, args, base_url, resp_spec = _gen_case(rng, idx)
            # Keep oversized diffs bounded for JSON IPC while still exceeding MAX_DIFF_BYTES on a few cases
            cases.append({'tool': tool, 'args': args, 'baseUrl': base_url, 'resp': resp_spec})

        js_worker = (
            "import { dispatchGitbillsMcpTool } from './js/src/gitbills_mcp.js';\n"
            "import { readFileSync } from 'node:fs';\n"
            "const enc = new TextEncoder();\n"
            "const cases = JSON.parse(readFileSync(0, 'utf8'));\n"
            "const out = [];\n"
            "for (const c of cases) {\n"
            "  const raw = enc.encode(c.resp.raw);\n"
            "  const fetchImpl = async (url) => {\n"
            "    let done = false;\n"
            "    return {\n"
            "      status: c.resp.status, url, redirected: false,\n"
            "      headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },\n"
            "      body: { cancel: async () => {}, getReader: () => ({\n"
            "        read: async () => done ? { done: true } : ((done = true), { done: false, value: raw }),\n"
            "        cancel: async () => {}, releaseLock: () => {},\n"
            "      }) },\n"
            "    };\n"
            "  };\n"
            "  const res = await dispatchGitbillsMcpTool(c.tool, c.args, {\n"
            "    baseUrl: c.baseUrl, nowMs: 1764331201000, fetchImpl,\n"
            "  });\n"
            "  out.push({\n"
            "    isError: res.isError,\n"
            "    error: res.structuredContent?.error ?? null,\n"
            "    text: res.content[0].text,\n"
            "  });\n"
            "}\n"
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
        js_out = json.loads(proc.stdout)
        self.assertEqual(len(js_out), PARITY_CASES)

        for idx, (c, js_res) in enumerate(zip(cases, js_out)):
            py_res = m.dispatch_gitbills_mcp_tool(
                c['tool'],
                c['args'],
                base_url=c['baseUrl'],
                now_ms=NOW_MS,
                opener=_mock_opener_for(c['resp']),
            )
            self.assertEqual(py_res['isError'], js_res['isError'], f'isError mismatch at #{idx} ({c["tool"]})')
            self.assertEqual(
                py_res['structuredContent'].get('error'),
                js_res['error'],
                f'error code mismatch at #{idx} ({c["tool"]})',
            )
            self.assertEqual(
                py_res['content'][0]['text'].encode('utf-8'),
                js_res['text'].encode('utf-8'),
                f'payload byte mismatch at #{idx} ({c["tool"]})',
            )


if __name__ == '__main__':
    unittest.main()
