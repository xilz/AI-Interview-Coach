"""Exercise the actual ASGI middleware stack without HTTP/AI dependencies."""
import asyncio
import unittest
from pathlib import Path
from unittest.mock import patch
import main


async def request(method, origin):
    boundary = 'cors-test-boundary'
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\naudio\r\n--{boundary}--\r\n').encode()
    headers = [(b'origin', origin.encode())]
    if method == 'OPTIONS':
        headers += [(b'access-control-request-method', b'POST'), (b'access-control-request-headers', b'content-type')]
    else:
        headers += [(b'content-type', f'multipart/form-data; boundary={boundary}'.encode()), (b'content-length', str(len(body)).encode())]
    scope = dict(type='http', asgi={'version': '3.0'}, http_version='1.1', method=method,
                 scheme='http', path='/api/interviews/upload', raw_path=b'/api/interviews/upload',
                 query_string=b'', headers=headers, server=('127.0.0.1', 8000), client=('127.0.0.1', 12345), root_path='')
    events = []
    async def receive():
        return {'type': 'http.request', 'body': body, 'more_body': False}
    async def send(event):
        events.append(event)
    with patch.object(main, '_convert_and_split', return_value=[Path('mock.wav')]), patch.object(main, '_transcribe_segment', return_value='mock transcript'):
        await main.app(scope, receive, send)
    start = next(e for e in events if e['type'] == 'http.response.start')
    return start['status'], dict(start['headers'])


class CorsTests(unittest.TestCase):
    def test_localhost_5176_post_and_preflight(self):
        for method in ('POST', 'OPTIONS'):
            with self.subTest(method=method):
                status, headers = asyncio.run(request(method, 'http://localhost:5176'))
                self.assertEqual(status, 200)
                self.assertEqual(headers[b'access-control-allow-origin'], b'http://localhost:5176')
                self.assertEqual(headers[b'access-control-allow-credentials'], b'true')
                self.assertIn(b'Origin', headers[b'vary'])
                if method == 'OPTIONS':
                    self.assertIn(b'POST', headers[b'access-control-allow-methods'])

    def test_all_local_development_ports(self):
        for host in ('localhost', '127.0.0.1'):
            for port in range(5173, 5200):
                origin = f'http://{host}:{port}'
                status, headers = asyncio.run(request('OPTIONS', origin))
                self.assertEqual(status, 200)
                self.assertEqual(headers[b'access-control-allow-origin'].decode(), origin)

    def test_outside_range_and_untrusted_hosts_are_not_allowed(self):
        for origin in ('http://localhost:5172', 'http://localhost:5200', 'http://127.0.0.1:5200',
                       'http://localhost.example.com:5176', 'http://example.com:5176',
                       'https://localhost:5176', 'http://127.0.0.2:5176'):
            for method in ('POST', 'OPTIONS'):
                status, headers = asyncio.run(request(method, origin))
                self.assertNotIn(b'access-control-allow-origin', headers)
                self.assertEqual(status, 400 if method == 'OPTIONS' else 200)
