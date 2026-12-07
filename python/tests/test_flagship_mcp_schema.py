import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from valun import flagship_mcp, mcp_server
from valun.agent import ValunAgent
from valun.client import FileStore

ROOT = Path(__file__).resolve().parents[2]
EXPECTED_TOOLS = ['valun_bond_check', 'valun_tab_verify', 'valun_coop_match', 'gitbills_audit_pr', 'gitbills_hunt']
EXPECTED_FLAGSHIP_NAMES = ['valun_bond_check', 'valun_tab_verify', 'valun_coop_match', 'gitbills_audit_pr', 'valun_status']


class FlagshipMcpSchemaTests(unittest.TestCase):
    def test_flagship_schema_matches_js_and_jsonrpc_tools_list(self):
        py_tools = flagship_mcp.flagship_mcp_tools()
        self.assertEqual([t['name'] for t in py_tools], EXPECTED_TOOLS)
        self.assertEqual(list(flagship_mcp.FLAGSHIP_TOOL_NAMES), EXPECTED_FLAGSHIP_NAMES)
        with tempfile.TemporaryDirectory() as td:
            srv = mcp_server.McpServer(ValunAgent(FileStore(str(Path(td) / 'p.json'))), approvals='none', toolset='flagship')
            listed = srv.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'})['result']['tools']
            self.assertEqual([t['name'] for t in listed], EXPECTED_FLAGSHIP_NAMES)
        script = "import {flagshipMcpTools} from './js/src/flagship_mcp.js'; console.log(JSON.stringify(flagshipMcpTools()));"
        proc = subprocess.run(['node', '--input-type=module', '-e', script], text=True, capture_output=True, cwd=ROOT, check=True)
        self.assertEqual(json.loads(proc.stdout), py_tools)

    def test_flagship_error_envelopes_parity_with_js(self):
        cases = [
            ('valun_bond_check', ['not-an-object'], 'bad_arguments', 'Arguments must be a JSON object.'),
            ('valun_bond_check', {'mode': 'invalid'}, 'bad_arguments', 'mode must be gate or workflow'),
            ('valun_tab_verify', {'mode': 'verify'}, 'bad_arguments', 'voucher is required for verify mode'),
            ('valun_tab_verify', {'mode': 'challenge'}, 'bad_arguments', 'payee_handle is required for challenge mode'),
            ('valun_tab_verify', {'mode': 'bogus'}, 'bad_arguments', 'mode must be verify, challenge, or claim_spend'),
            ('valun_coop_match', {'members': 'not-an-array'}, 'bad_arguments', 'members must be an array'),
            ('nonexistent_tool', {}, 'unknown_tool', 'Unknown flagship tool: nonexistent_tool'),
        ]
        for name, args, code, message in cases:
            res = flagship_mcp.dispatch_flagship_mcp_tool(name, args)
            self.assertTrue(res['isError'])
            self.assertEqual(res['structuredContent'], {'error': code, 'message': message})
            self.assertEqual(json.loads(res['content'][0]['text']), {'error': code, 'message': message})
