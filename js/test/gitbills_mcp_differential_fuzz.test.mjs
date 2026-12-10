import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_BASE_URL,
  MAX_DIFF_BYTES,
  dispatchGitbillsMcpTool,
  gitbillsMcpTools,
} from '../src/gitbills_mcp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NOW_MS = 1_764_331_201_000;
const enc = new TextEncoder();

const ALL_TOOLS = [
  'gitbills_hunt',
  'gitbills_audit_pr',
  'gitbills_repo_scan',
  'gitbills_leaderboard',
  'gitbills_scout',
  'gitbills_combine',
  'gitbills_specialists',
  'gitbills_probe_preview',
  'gitbills_xray',
];

const ADV_URLS = [
  'http://127.0.0.1/api',
  'https://127.0.0.1/api',
  'https://2130706433/api',
  'https://0x7f000001/api',
  'https://[::1]/api',
  'https://user:pass@example.com/api',
  'file:///etc/passwd',
  'javascript:alert(1)',
  'https://api.example.com/v1/items',
  '',
];

const ADV_REPOS = ['acme/demo', '../evil', 'owner/..', 'owner/repo?x=1', 'owner/repo\n', '', 123, null];
const ADV_HANDLES = ['alice-dev', 'ab', '1abc', 'BadHandle', 'a'.repeat(25), '', 42, null];
const ADV_NUMS = [0, 1, 20, 50, 51, -1, 1e3, 1.5, true, '1e3', '', null];

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s;
  };
}

function makeMockFetch(status, rawText) {
  const bytes = enc.encode(rawText);
  return async (url) => {
    let done = false;
    return {
      status,
      url,
      redirected: false,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => (done ? { done: true } : ((done = true), { done: false, value: bytes })),
          cancel: async () => {},
          releaseLock: () => {},
        }),
      },
    };
  };
}

test('JS gitbills_mcp handles 5,000 seeded adversarial cases across all tools with zero unhandled throws', async () => {
  const nextInt = lcg(20261203);
  const pick = (arr) => arr[nextInt() % arr.length];
  const toolNames = new Set(gitbillsMcpTools().map((t) => t.name));
  for (const name of ALL_TOOLS) assert.ok(toolNames.has(name));

  let errs = 0;
  let oks = 0;
  for (let i = 0; i < 5000; i += 1) {
    const tool = i % 17 === 0 ? 'unknown_tool' : ALL_TOOLS[i % ALL_TOOLS.length];
    const baseUrl = i % 11 === 0 ? pick(ADV_URLS.slice(0, 7)) : DEFAULT_BASE_URL;
    let args;
    if (i % 5 === 0) args = pick([null, [], true, 0, 'bad', { __extra__: 1 }]);
    else if (tool === 'gitbills_probe_preview') args = { target_kind: pick(['openapi', 'mcp', 'bad']), target_url: pick(ADV_URLS) };
    else if (tool === 'gitbills_audit_pr') args = { diff: pick(['', 'not-diff', 'x'.repeat(MAX_DIFF_BYTES + 1)]) };
    else if (tool === 'gitbills_xray') args = { manifest_kind: pick(['package_json', 'bad']), manifest_text: pick(['{}', '{bad', '']) };
    else args = { repo: pick(ADV_REPOS), handle: pick(ADV_HANDLES), limit: pick(ADV_NUMS) };

    const res = await dispatchGitbillsMcpTool(tool, args, {
      baseUrl,
      nowMs: NOW_MS,
      fetchImpl: makeMockFetch(i % 4 === 0 ? 500 : 200, i % 3 === 0 ? 'not-json' : '{}'),
    });
    assert.equal(typeof res.isError, 'boolean');
    assert.equal(res.content.length, 1);
    assert.equal(typeof res.content[0].text, 'string');
    if (res.isError) errs += 1;
    else oks += 1;
  }
  assert.ok(errs > 1000);
  assert.ok(oks >= 10);
});

test('JS and Python gitbills_mcp agree byte-for-byte on 100 shared SSRF/envelope/tool vectors', async () => {
  const nextInt = lcg(20261255);
  const pick = (arr) => arr[nextInt() % arr.length];
  const cases = [];
  for (let i = 0; i < 100; i += 1) {
    const tool = ALL_TOOLS[i % ALL_TOOLS.length];
    const baseUrl = i % 5 === 0 ? pick(ADV_URLS.slice(0, 6)) : DEFAULT_BASE_URL;
    const args = tool === 'gitbills_probe_preview'
      ? { target_kind: 'openapi', target_url: pick(ADV_URLS) }
      : tool === 'gitbills_audit_pr'
        ? { diff: pick(['', 'diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-1\n+2\n']) }
        : { repo: pick(ADV_REPOS) };
    cases.push({ tool, args, baseUrl, status: 200, raw: '{}' });
  }
  const pyCode = [
    'import io, json, sys',
    `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'python', 'src'))})`,
    'from valun import gitbills_mcp as m',
    'class R:',
    '    def __init__(self, raw, status, url): self._b=io.BytesIO(raw); self.status=status; self._u=url; self.headers={"content-type":"application/json"}',
    '    def geturl(self): return self._u',
    '    def read(self, n=-1): return self._b.read(n)',
    '    def close(self): self._b.close()',
    '    def __enter__(self): return self',
    '    def __exit__(self, *a): self.close()',
    'cases = json.loads(sys.stdin.buffer.read().decode("utf-8"))',
    'out = []',
    'for c in cases:',
    '    r = m.dispatch_gitbills_mcp_tool(c["tool"], c["args"], base_url=c["baseUrl"], now_ms=1764331201000, opener=lambda req, timeout=10, c=c: R(c["raw"].encode(), c["status"], req.full_url))',
    '    out.append({"isError": r["isError"], "error": r["structuredContent"].get("error"), "text": r["content"][0]["text"]})',
    'sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8"))',
  ].join('\n');
  const pyOut = JSON.parse(execFileSync((process.platform === 'win32' ? 'python' : 'python3'), ['-B', '-c', pyCode], { input: JSON.stringify(cases), encoding: 'utf8' }));
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    const jsRes = await dispatchGitbillsMcpTool(c.tool, c.args, {
      baseUrl: c.baseUrl,
      nowMs: NOW_MS,
      fetchImpl: makeMockFetch(c.status, c.raw),
    });
    assert.equal(jsRes.isError, pyOut[i].isError, `isError mismatch #${i}`);
    assert.equal(jsRes.structuredContent.error ?? null, pyOut[i].error, `error mismatch #${i}`);
    assert.equal(jsRes.content[0].text, pyOut[i].text, `text mismatch #${i}`);
  }
});
