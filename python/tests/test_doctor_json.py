"""Offline unit tests for `valun doctor --json` (issue #73)."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'python' / 'src'))

from valun import cli
from valun import client as vc


def run_doctor_json(args_list, *, env=None, request_side_effect=None, request_return=None):
    """Run `valun doctor ...` in-process, capturing stdout/stderr and exit code."""
    env = {} if env is None else env
    buf = io.StringIO()
    err = io.StringIO()
    old_argv = sys.argv[:]
    old_env = os.environ.copy()
    try:
        os.environ.update(env)
        sys.argv = ['valun'] + args_list
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
            if request_side_effect is not None or request_return is not None:
                def fake_request(method, path, body=None, *, auth=True, token=None, idem=None, owner_sig=None):
                    if request_side_effect is not None:
                        if isinstance(request_side_effect, Exception):
                            raise request_side_effect
                        return request_side_effect(method, path, body, auth=auth, token=token, idem=idem, owner_sig=owner_sig)
                    return request_return
                with mock.patch.object(vc.Client, 'request', side_effect=fake_request):
                    rc = cli.main()
            else:
                rc = cli.main()
    finally:
        sys.argv = old_argv
        os.environ.clear()
        os.environ.update(old_env)
    return rc, buf.getvalue(), err.getvalue()


class DoctorJsonTests(unittest.TestCase):
    def test_doctor_report_json_healthy_shape(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = cli._doctor_report(['all good'], [], [], json_mode=True)
        self.assertEqual(rc, 0)
        payload = json.loads(buf.getvalue())
        self.assertEqual(set(payload.keys()), {'ok', 'version', 'python_version', 'checks'})
        self.assertIs(payload['ok'], True)
        self.assertIsInstance(payload['version'], str)
        self.assertIsInstance(payload['python_version'], str)
        self.assertEqual(payload['checks'], [{'name': 'ok.1', 'ok': True, 'detail': 'all good'}])
        # ASCII-only / deterministic encoding
        self.assertEqual(buf.getvalue(), json.dumps(payload, ensure_ascii=True, separators=(',', ':'), sort_keys=True) + '\n')

    def test_doctor_report_json_failing_shape(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = cli._doctor_report(['base ok'], ['broken thing'], ['heads up'], json_mode=True)
        self.assertEqual(rc, 1)
        payload = json.loads(buf.getvalue())
        self.assertIs(payload['ok'], False)
        self.assertEqual(payload['checks'], [
            {'name': 'ok.1', 'ok': True, 'detail': 'base ok'},
            {'name': 'alert.1', 'ok': True, 'detail': 'heads up'},
            {'name': 'problem.1', 'ok': False, 'detail': 'broken thing'},
        ])

    def test_doctor_report_text_mode_unchanged(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = cli._doctor_report(['ok line'], ['fix line'], [])
        out = buf.getvalue()
        self.assertEqual(rc, 1)
        self.assertIn('  ok    ok line', out)
        self.assertIn('  FIX   fix line', out)
        self.assertIn('1 thing(s) to fix.', out)

    def test_cli_doctor_json_failing_when_not_joined(self):
        # Fresh temp home => no profile, not joined. Mock server info to be reachable & healthy.
        info = {'network': 'valun-testnet-1', 'unit': 'nanoERG', 'tracker_nft_id': 'a'*64, 'denomination': 1000000}
        with tempfile.TemporaryDirectory() as home:
            env = {'VALUN_HOME': home, 'VALUN_SERVER': 'https://valun.test'}
            rc, out, _err = run_doctor_json(['--profile', 'p1', 'doctor', '--json'], env=env, request_return=info)
        self.assertEqual(rc, 1)
        payload = json.loads(out)
        self.assertIs(payload['ok'], False)
        self.assertIsInstance(payload['version'], str)
        self.assertTrue(payload['python_version'])
        self.assertTrue(any(c['name'] == 'runtime' and c['ok'] is True for c in payload['checks']))
        self.assertTrue(any(c['ok'] is False and 'Not connected' in c['detail'] for c in payload['checks']))
        # no non-ASCII
        out.strip().encode('ascii')

    def test_cli_doctor_json_healthy_joined_profile(self):
        info = {'network': 'valun-testnet-1', 'unit': 'nanoERG', 'tracker_nft_id': 'a'*64, 'denomination': 1000000}
        me = {
            'participant': {'handle': 'alice', 'status': 'active'},
            'mandate': {'max_issue_per_deal': 1000, 'max_issue_outstanding': 5000},
        }
        counters_status = {'incoming': [], 'outgoing': []}

        def fake_request(method, path, body=None, *, auth=True, token=None, idem=None, owner_sig=None):
            if method == 'GET' and path == '/pilot/v1/info':
                return info
            if method == 'GET' and path == '/pilot/v1/me':
                return me
            if method == 'GET' and path == '/pilot/v1/counters/status':
                return counters_status
            raise AssertionError(f'unexpected request {method} {path}')

        with tempfile.TemporaryDirectory() as home:
            # Write a minimal joined profile.
            profile = {
                'participant_id': 'vp_000000000001',
                'handle': 'alice',
                'secret': '11' * 32,
                'agent_token': 'tok_test',
                'server': 'https://valun.test',
                'network': 'valun-testnet-1',
                'pins': {'tracker_nft_id': 'a'*64, 'denomination': 1000000},
                'approvals': 'auto',
            }
            os.makedirs(os.path.join(home, 'profiles'), exist_ok=True)
            p = os.path.join(home, 'profiles', 'p1.json')
            with open(p, 'w', encoding='utf-8') as f:
                json.dump(profile, f)
            os.chmod(p, 0o600)
            env = {'VALUN_HOME': home, 'VALUN_SERVER': 'https://valun.test'}
            rc, out, _err = run_doctor_json(['--profile', 'p1', 'doctor', '--json'], env=env, request_side_effect=fake_request)

        self.assertEqual(rc, 0, out)
        payload = json.loads(out)
        self.assertIs(payload['ok'], True)
        self.assertEqual(payload['version'], cli.__version__)
        # has runtime and agent checks
        names = [c['name'] for c in payload['checks']]
        self.assertIn('runtime', names)
        self.assertTrue(any(c['name'] == 'agent' and c['ok'] is True for c in payload['checks']))
        self.assertTrue(all(isinstance(c['ok'], bool) and isinstance(c['name'], str) and isinstance(c['detail'], str) for c in payload['checks']))
        out.strip().encode('ascii')

    def test_cli_doctor_json_server_unreachable_is_failure(self):
        with tempfile.TemporaryDirectory() as home:
            env = {'VALUN_HOME': home, 'VALUN_SERVER': 'https://valun.test'}
            rc, out, _err = run_doctor_json(
                ['--profile', 'p1', 'doctor', '--json'],
                env=env,
                request_side_effect=vc.ValunError('unreachable', 'connection refused'),
            )
        self.assertNotEqual(rc, 0)
        payload = json.loads(out)
        self.assertIs(payload['ok'], False)
        self.assertTrue(any(c['name'] == 'server.reachable' and c['ok'] is False for c in payload['checks']))

    def test_cli_doctor_without_json_preserves_human_output(self):
        info = {'network': 'valun-testnet-1', 'unit': 'nanoERG', 'tracker_nft_id': 'a'*64, 'denomination': 1000000}
        with tempfile.TemporaryDirectory() as home:
            env = {'VALUN_HOME': home, 'VALUN_SERVER': 'https://valun.test'}
            rc, out, _err = run_doctor_json(['--profile', 'p1', 'doctor'], env=env, request_return=info)
        # human mode: not JSON, has the classic markers
        self.assertIn('  ok    ', out)
        self.assertTrue(out.strip().endswith('thing(s) to fix.') or out.strip().endswith('All set.'))
        with self.assertRaises(Exception):
            json.loads(out)


if __name__ == '__main__':
    unittest.main()
