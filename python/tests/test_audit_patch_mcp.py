"""The supplied diff can be audited through agent, MCP and CLI without joining, signing or running its code."""
import contextlib
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'python' / 'src'))

from valun import agent as va, cli, client as vc, harness, mcp_server, schemas  # noqa: E402

NAME = 'valun_audit_patch'
VECTORS = json.loads((ROOT / 'spec/vectors/audit-patch-mcp.json').read_text())['cases']
BY_NAME = {case['name']: case for case in VECTORS}


@contextlib.contextmanager
def no_external_effects():
    """An offline audit must not ask a client, open sockets, spawn processes or write input files."""
    with contextlib.ExitStack() as stack:
        for obj, name in ((socket, 'socket'), (socket, 'create_connection'), (vc.Client, 'request'),
                          (subprocess, 'run'), (subprocess, 'Popen'), (tempfile, 'TemporaryDirectory')):
            stack.enter_context(mock.patch.object(obj, name, side_effect=AssertionError('offline audit had effects')))
        yield


class AuditPatchTool(unittest.TestCase):
    def test_all_recorded_inputs_work_without_a_profile_or_external_effects(self):
        agent = va.ValunAgent(store=None)
        with no_external_effects(), mock.patch.object(agent, 'client', side_effect=AssertionError('profile read')):
            for case in VECTORS:
                with self.subTest(case['name']):
                    args = copy.deepcopy(case['arguments'])
                    self.assertEqual(agent.call_safe(NAME, args), case['expect'])
                    self.assertEqual(args, case['arguments'])

    def test_options_change_the_audit_and_defaults_are_identical(self):
        run = lambda case: va.ValunAgent(None).call_safe(NAME, BY_NAME[case]['arguments'])
        clean = run('clean-defaults')
        self.assertEqual(clean, run('clean-explicit-options'))
        self.assertEqual(clean, run('ignored-unknown-fields'))
        self.assertEqual(clean['verdict'], 'clean')
        self.assertFalse(clean['patch_audit']['touches_tests'])
        self.assertEqual(run('clean-with-tests')['verdict'], 'clean')
        self.assertTrue(run('clean-with-tests')['patch_audit']['touches_tests'])
        for case in ('flagged-without-tests', 'flagged-forbidden-path', 'flagged-hunk'):
            self.assertEqual(run(case)['verdict'], 'flagged', case)
        self.assertEqual(run('flagged-forbidden-path')['patch_audit']['sensitive_paths'], ['src/add.py'])
        self.assertFalse(run('flagged-hunk')['patch_audit']['hunk_integrity_ok'])

    def test_harness_errors_keep_their_codes_without_changing_other_tool_errors(self):
        with self.assertRaises(vc.ValunError) as caught:
            va.ValunAgent(None).call(NAME, {'patch': ''})
        self.assertEqual((caught.exception.code, caught.exception.extra['field']), ('bad_patch', 'patch'))
        self.assertEqual(va.ValunAgent(None).call_safe(NAME, {'patch': ''}),
                         {'error': 'bad_patch', 'message': 'the patch is empty'})

    def test_core_schemas_stay_unchanged_and_the_tool_is_read_only_closed_world(self):
        # Pin the public 17-tool contract separately from this package's extended tool list.
        core = json.dumps(schemas.ALL, sort_keys=True, separators=(',', ':')).encode()
        self.assertEqual(hashlib.sha256(core).hexdigest(),
                         '3684f5f5211e7f9475bf24cbde154651198acd172c9ac4068fc4875ca4310100')
        self.assertEqual(len(schemas.ALL), 17)
        self.assertNotIn(NAME, va.TOOL_NAMES + list(va.PRESENTMENT_SIGNING_TOOLS))
        self.assertIn(NAME, va.PRESENTMENT_READ_ONLY_TOOLS)
        for compact in (False, True):
            for mode in ('ask', 'none', 'client-prompt', 'console'):
                definition = next(t for t in mcp_server.tool_list(mode, compact=compact) if t['name'] == NAME)
                self.assertEqual(definition['annotations'], {'title': mcp_server.TITLES[NAME], 'readOnlyHint': True,
                                  'destructiveHint': False, 'idempotentHint': True, 'openWorldHint': False})
                self.assertNotIn('_meta', definition)
                self.assertEqual(definition['inputSchema']['required'], ['patch'])
                if compact:
                    reduced = {'name': NAME, 'description': definition['description'],
                               'parameters': definition['inputSchema']}
                    self.assertLessEqual(len(json.dumps(reduced)), 400)

    def test_mcp_audits_and_refuses_bad_arguments_without_asking_in_every_mode(self):
        for mode in ('ask', 'none', 'client-prompt', 'console'):
            agent, output = va.ValunAgent(None), io.BytesIO()
            server = mcp_server.McpServer(agent, mode, inp=io.BytesIO(), out=output)
            server.version = '2025-06-18'
            server.client_caps = {'elicitation': {}}
            with no_external_effects(), mock.patch.object(agent, 'client', side_effect=AssertionError('profile read')):
                for case in VECTORS:
                    with self.subTest(mode=mode, case=case['name']):
                        response = server.call(NAME, copy.deepcopy(case['arguments']))
                        self.assertEqual(response['structuredContent'], case['expect'])
                        self.assertEqual(response['isError'], 'error' in case['expect'])
            self.assertNotIn(b'elicitation/create', output.getvalue())

    def test_cli_lists_and_calls_the_offline_tool_without_joining(self):
        with tempfile.TemporaryDirectory() as task_home, mock.patch.dict(os.environ, {'VALUN_HOME': task_home,
                                                                                   'VALUN_KEYCHAIN': 'off'}):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(cli.main(['--profile', 'audit-test', 'tools']), 0)
            self.assertIn(NAME, [tool['name'] for tool in json.loads(output.getvalue())])
            for case_name in ('clean-defaults', 'flagged-without-tests', 'empty-patch'):
                case = BY_NAME[case_name]
                output = io.StringIO()
                with contextlib.redirect_stdout(output), no_external_effects(), \
                        mock.patch('builtins.input', side_effect=AssertionError('offline tool prompted')):
                    result = cli.main(['--profile', 'audit-test', 'call', NAME, json.dumps(case['arguments'])])
                self.assertEqual(result, 1 if 'error' in case['expect'] else 0)
                self.assertEqual(json.loads(output.getvalue()), case['expect'])

    def test_utf8_byte_limit_is_enforced_before_parsing_the_patch(self):
        args = {'patch': '\u00e9' * (harness.PATCH_MAX_BYTES // 2 + 1)}
        with mock.patch.object(harness, '_parse_patch', side_effect=AssertionError('oversized patch parsed')):
            response = va.ValunAgent(None).call_safe(NAME, args)
        self.assertEqual(response['error'], 'too_large')

    def test_cli_does_not_open_or_construct_a_profile_client(self):
        for case_name in ('clean-defaults', 'empty-patch'):
            case, output = BY_NAME[case_name], io.StringIO()
            with contextlib.redirect_stdout(output), \
                    mock.patch.object(cli, '_store', side_effect=AssertionError('CLI opened a profile')), \
                    mock.patch.object(vc, 'Client', side_effect=AssertionError('CLI constructed a client')), \
                    mock.patch.object(va.ValunAgent, 'client', side_effect=AssertionError('agent read a profile')):
                rc = cli.main(['--profile', 'not-readable', 'call', NAME, json.dumps(case['arguments'])])
            self.assertEqual(rc, 1 if 'error' in case['expect'] else 0)
            self.assertEqual(json.loads(output.getvalue()), case['expect'])

    def test_python_and_javascript_match_every_complete_result(self):
        script = """
import fs from 'node:fs';
import {Client, MemoryStore, ValunAgent} from './js/src/index.js';
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
const client = new Client(new MemoryStore());
client.request = () => {throw new Error('offline tool contacted a server');};
globalThis.fetch = () => {throw new Error('offline tool fetched');};
const agent = new ValunAgent(client);
const results = [];
for (const c of cases) results.push(await agent.callSafe('valun_audit_patch', c.arguments));
process.stdout.write(JSON.stringify(results));
"""
        result = subprocess.run(['node', '--input-type=module', '-e', script], input=json.dumps(VECTORS),
                                capture_output=True, text=True, cwd=ROOT, timeout=30, check=True)
        self.assertEqual(json.loads(result.stdout), [case['expect'] for case in VECTORS])


if __name__ == '__main__':
    unittest.main()
