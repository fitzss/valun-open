"""The cross-language gate for parse_bounty_comment (Wave 42): every case of spec/vectors/bounty-comments.json through
the Python parser and through the JavaScript one (node, js/src/gh.js), answer by answer. Exit 0 with
'<n> cases, 0 disagreements' when both clients answer alike and every answer is the one the case records (`expect`);
exit 1 naming each case that differs.

    python spec/vectors/check_bounty_comments.py [--node NODE]

Standard library only."""
import argparse
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, 'python', 'src'))

from valun.gh import parse_bounty_comment  # noqa: E402

VECTORS = os.path.join(HERE, 'bounty-comments.json')
KEYS = ('ok', 'code', 'kind', 'bill_id', 'deal_id', 'counter_id', 'repo', 'issue')


def py_answers(cases):
    return [parse_bounty_comment(c['text']) for c in cases]


def js_answers(node, cases):
    r = subprocess.run([node, os.path.join(HERE, 'bounty_comments_runner.mjs')], capture_output=True, text=True,
                       encoding='utf-8', cwd=ROOT)
    if r.returncode != 0:
        raise SystemExit(f'the JavaScript runner failed ({r.returncode}): {r.stderr.strip()[:2000]}')
    return [json.loads(line) for line in r.stdout.splitlines() if line.strip()]


def disagreements(node='node'):
    """[(name, what, python answer, javascript answer)] and the number of cases."""
    with open(VECTORS, encoding='utf-8') as f:
        cases = json.load(f)['cases']
    py, js = py_answers(cases), js_answers(node, cases)
    out = []
    for case, a, b in zip(cases, py, js):
        for key in KEYS:
            if a.get(key) != case['expect'].get(key):
                out.append((case['name'], f'python {key}', a.get(key), case['expect'].get(key)))
            if b.get(key) != case['expect'].get(key):
                out.append((case['name'], f'js {key}', b.get(key), case['expect'].get(key)))
            if a.get(key) != b.get(key):
                out.append((case['name'], f'parity {key}', a.get(key), b.get(key)))
    return out, len(cases)


def main(argv=None):
    ap = argparse.ArgumentParser(description='cross-language parity for parse_bounty_comment')
    ap.add_argument('--node', default='node')
    args = ap.parse_args(argv)
    bad, n = disagreements(args.node)
    for name, what, got, want in bad:
        print(f'{name}: {what} = {got!r}, expected {want!r}')
    print(f'{n} cases, {len(bad)} disagreements')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
