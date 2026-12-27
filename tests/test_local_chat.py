"""Host-side discovery is read-only and never follows a service to another host."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from threading import Thread
import unittest
from unittest.mock import patch

from ai_sandbox_factory import local_chat


class LocalChat(unittest.TestCase):
    def server(self, models, props=None, *, status=200):
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append((self.path, self.headers.get('Authorization')))
                self.send_response(status)
                if status == 302:
                    self.send_header('Location', '/redirect')
                self.end_headers()
                body = {'data': models} if self.path == '/v1/models' else props
                self.wfile.write(json.dumps(body).encode())

            def log_message(self, *args):
                pass

        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = Thread(target=server.serve_forever, args=(.01,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server.server_port, requests

    def test_explicit_ports_retain_server_identity_and_require_usable_metadata(self):
        one, a = self.server([{'id': 'same', 'name': 'First', 'context_length': 1024},
                              {'id': 'speech', 'context_length': 1024, 'capabilities': {'chat': False}},
                              {'id': 'other', 'max_model_len': 8192}])
        two, b = self.server([{'id': 'same'}], {'default_generation_settings': {'n_ctx': 2048}})
        with patch.dict(os.environ, {'http_proxy': 'http://127.0.0.1:1', 'no_proxy': ''}):
            result = local_chat.discover({'ports': f'{one}, {two},{one}'})
        self.assertEqual(result, {'models': [
            {'port': one, 'id': 'same', 'name': 'First'}, {'port': one, 'id': 'other', 'name': 'other'},
            {'port': two, 'id': 'same', 'name': 'same'}], 'errors': []})
        self.assertEqual(a, [('/v1/models', None)])
        self.assertEqual(b, [('/v1/models', None), ('/props', None)])

    def test_partial_success_auth_and_redirects_disclose_no_response_bodies(self):
        one, _ = self.server([{'id': 'ok', 'context_length': 1024}])
        two, private = self.server('private response', status=401)
        three, redirect = self.server('private response', status=302)
        result = local_chat.discover({'ports': f'{one},{two},{three}'})
        self.assertEqual([row['id'] for row in result['models']], ['ok'])
        self.assertEqual([(row['port'], row['needs_key']) for row in result['errors']], [(two, True), (three, False)])
        self.assertNotIn('private response', str(result))
        self.assertEqual(private, [('/v1/models', None)])
        self.assertEqual(redirect, private)

    def test_reject_ambiguous_or_unusable_metadata(self):
        for rows in ([{'id': 'a'}, {'id': 'a'}], [{'id': 'a'}, {'id': 'b'}],
                     [{'id': 'a', 'state': 'loading', 'context_length': 1024}],
                     [{'id': 'a', 'context_length': 1024, 'owned_by': 'lemonade', 'labels': ['tts']}],
                     [{'id': 'a\ninvalid'}], []):
            with self.subTest(rows=rows), patch.object(local_chat, '_get', return_value={'data': rows}):
                result = local_chat.discover({'ports': '8000'})
                self.assertFalse(result['models'])
                self.assertTrue(result['errors'])

    def test_limit_probes_before_connecting_to_any_port(self):
        ports = list(range(8000, 8000 + local_chat.MAX_PORTS))
        with patch.object(local_chat, '_read_port', return_value=([], None)) as read:
            with self.assertRaisesRegex(ValueError, 'smaller groups'):
                local_chat.discover({'ports': ','.join(map(str, [*ports, 9000]))})
            read.assert_not_called()
            local_chat.discover({'ports': ','.join(map(str, ports))})
            self.assertCountEqual([c.args[0] for c in read.call_args_list], ports)

    def test_reject_unreviewed_probes_and_access_grants(self):
        with patch.object(local_chat, '_get') as request:
            for body in ({'ports': '1-65535'}, {'ports': 'http://example.test'}, {'ports': '8000', 'key': 's'},
                         {'ports': '0'}, {'ports': '65536'}, {'ports': [1, 2]}, {'ports': '8000,'}):
                with self.assertRaises(ValueError):
                    local_chat.discover(body)
            request.assert_not_called()
        choice = {'port': 8000, 'id': 'example'}
        self.assertEqual(local_chat.selection(choice, '8000'), choice)
        for bad in ('8001', '8000,8001', None):
            with self.assertRaises(ValueError):
                local_chat.selection(choice, bad)
