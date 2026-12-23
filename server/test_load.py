"""Too many, unfinished or hostile requests. Run: python3 -m unittest discover -s server -v"""

import contextlib
import http.client
import io
import json
import os
import plistlib
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

import app
from test_app import ServerCase

PLIST = os.path.join(app.REPO, 'deploy', 'com.daybreak.server.plist')


def head(path, length, address, method='POST', token=''):
    return ('%s %s HTTP/1.1\r\nHost: x\r\nCF-Connecting-IP: %s\r\nAuthorization: Bearer %s\r\nContent-Length: %d\r\n\r\n'
            % (method, path, address, token, length)).encode()


def answer(sock):
    """(status, body) of the next response, or None if the connection was closed without one."""
    resp = http.client.HTTPResponse(sock)
    try:
        resp.begin()
        return resp.status, json.loads(resp.read().decode())
    except (http.client.HTTPException, ConnectionError):
        return None
    finally:
        resp.close()


class LoadCase(ServerCase):
    cfg_overrides = {'trust_proxy': True}

    def setUp(self):
        super().setUp()
        self.log = io.StringIO()
        redirect = contextlib.redirect_stderr(self.log)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def open(self, data=b''):
        sock = socket.create_connection(('127.0.0.1', self.port), timeout=10)
        self.addCleanup(sock.close)
        sock.sendall(data)
        return sock


class TestSlowRequests(LoadCase):
    def trickle(self, sock, seconds):
        """A byte every 0.1 s, until the server answers or closes."""
        end = time.monotonic() + seconds
        sock.settimeout(0.1)
        while time.monotonic() < end:
            with contextlib.suppress(OSError):
                sock.sendall(b'x')
            with contextlib.suppress(socket.timeout):
                if sock.recv(1, socket.MSG_PEEK) is not None:
                    break
        sock.settimeout(10)

    def test_a_trickled_body_has_a_total_deadline(self):
        with mock.patch.object(app, 'BODY_SECONDS', 1, create=True):
            sock = self.open(head('/api/login', 500, '203.0.113.1'))
            started = time.monotonic()
            self.trickle(sock, 4)
        self.assertLess(time.monotonic() - started, 3)
        status, body = answer(sock)
        self.assertEqual((status, body['code']), (408, 'timeout'))

    def test_trickled_headers_have_a_total_deadline(self):
        with mock.patch.object(app.Handler, 'timeout', 1):
            sock = self.open(b'GET /api/health HTTP/1.1\r\nX: ')
            started = time.monotonic()
            self.trickle(sock, 4)
        self.assertLess(time.monotonic() - started, 3)
        self.assertIsNone(answer(sock))

    def test_a_slow_steady_upload_succeeds(self):
        token = self.signup()
        body = json.dumps({'data': {'keys': {'sat-app:history': 'x' * 200_000}}}).encode()
        # 0.5 s plus 2 s for the size: slower than that fails, this one takes about 1.5 s
        with mock.patch.multiple(app, create=True, BODY_SECONDS=0.5, BODY_BYTES_PER_SECOND=100_000):
            sock = self.open(head('/api/progress', len(body), '203.0.113.1', 'PUT', token))
            for i in range(0, len(body), 20_000):
                time.sleep(0.15)
                sock.sendall(body[i:i + 20_000])
            self.assertEqual(answer(sock)[0], 200)

    def test_the_real_deadlines_outlast_the_app(self):
        # www/js/account.js gives up after 12 s, or 30 s for an upload.
        self.assertGreaterEqual(app.BODY_SECONDS, 30)
        self.assertLessEqual(app.BODY_SECONDS + 1_900_000 / app.BODY_BYTES_PER_SECOND, 90)

    def test_the_database_is_closed_while_a_body_arrives(self):
        token = self.signup()
        store = self.server.store
        with mock.patch.object(store, 'connect', side_effect=store.connect) as connect:
            for method, path in (('POST', '/api/signup'), ('POST', '/api/login'), ('POST', '/api/report'),
                                 ('PUT', '/api/progress'), ('DELETE', '/api/account')):
                self.open(head(path, 100, '203.0.113.1', method, token))
            time.sleep(0.5)
            connect.assert_not_called()


class TestAnswersBeforeTheBody(LoadCase):
    cfg_overrides = {'trust_proxy': True, 'rate_login': (2, 60)}

    def test_login_limit_does_not_wait_for_the_body(self):
        for _ in range(2):
            self.open(head('/api/login', 100, '203.0.113.1'))
        time.sleep(0.3)
        sock = self.open(head('/api/login', 100, '203.0.113.1'))
        self.assertEqual(answer(sock)[0], 429)
        # The rest of the body must not be met with a reset: that can cost the client the answer.
        sock.sendall(b'x' * 50)
        time.sleep(0.2)
        sock.sendall(b'x' * 50)
        self.assertEqual(sock.recv(1), b'')

    def test_an_unread_body_is_never_taken_for_the_next_request(self):
        inner = b'GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n'
        chunked = b'%x\r\n%s\r\n0\r\n\r\n' % (len(inner), inner)
        for request in (
            b'POST /api/report HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n' + chunked,
            b'OPTIONS /api/report HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n%s' % (len(inner), inner),
            b'GET /app.js HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n%s' % (len(inner), inner),
        ):
            sock, got = self.open(request), b''
            sock.settimeout(5)
            while True:
                part = sock.recv(65536)
                if not part:
                    break
                got += part
            self.assertEqual(got.count(b'HTTP/1.1 '), 1, request)


class TestConnectionCap(LoadCase):
    def setUp(self):
        super().setUp()
        patch = mock.patch.object(app, 'MAX_CONNECTIONS', 6, create=True)
        patch.start()
        self.addCleanup(patch.stop)

    def health(self):
        self.assertEqual(self.request('GET', '/api/health', headers={'CF-Connecting-IP': '198.51.100.1'})[0], 200)

    def test_one_address_cannot_push_out_a_slow_upload(self):
        token = self.signup()
        body = json.dumps({'data': {'keys': {}}}).encode()
        slow = self.open(head('/api/progress', len(body), '198.51.100.7', 'PUT', token) + body[:5])
        time.sleep(0.2)
        for _ in range(20):
            self.open(head('/api/progress', 100, '203.0.113.1', 'PUT'))
            self.health()
            self.assertLessEqual(len(self.server.open), 6)
        slow.sendall(body[5:])
        self.assertEqual(answer(slow)[0], 200)

    def test_many_addresses_cannot_lock_others_out(self):
        for i in range(20):
            self.open(head('/api/login', 100, '203.0.113.%d' % i))
            self.health()
        self.assertLessEqual(len(self.server.open), 6)

    def test_idle_and_silent_connections_cannot_lock_others_out(self):
        for i in range(20):
            self.open(b'GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n' if i % 2 else b'')
            self.health()
        self.assertNotIn('Traceback', self.log.getvalue())

    def test_a_request_being_answered_is_never_dropped(self):
        self.signup()
        go, original = threading.Event(), app.verify_password

        def wait(password, stored):
            go.wait(10)
            return original(password, stored)
        body = json.dumps({'email': 'student@example.com', 'password': 'correct horse'}).encode()
        with mock.patch.object(app, 'verify_password', wait):
            logins = [self.open(head('/api/login', len(body), '198.51.100.%d' % i) + body) for i in range(6)]
            time.sleep(0.5)
            self.assertIsNone(answer(self.open(head('/api/login', 100, '203.0.113.1'))))    # refused, not queued for ever
            go.set()
            self.assertEqual([answer(s)[0] for s in logins], [200] * 6)
        self.health()


class TestDeletionGuesses(LoadCase):
    cfg_overrides = {'trust_proxy': True, 'rate_login': (3, 60)}

    def delete(self, token, password, address='203.0.113.1'):
        return self.request('DELETE', '/api/account', {'password': password}, token=token, headers={'CF-Connecting-IP': address})

    def login(self, email):
        return self.request('POST', '/api/login', {'email': email, 'password': 'correct horse'},
                            headers={'CF-Connecting-IP': '198.51.100.1'})

    def test_wrong_guesses_are_limited(self):
        token = self.signup('me@example.com')
        other = self.signup('other@example.com')
        # Changing address doesn't help, and past the limit even the right password isn't tried.
        self.assertEqual([self.delete(token, 'wrong %d' % i, '203.0.113.%d' % i)[0] for i in range(4)], [403] * 3 + [429])
        status, body, resp = self.delete(token, 'correct horse')
        self.assertEqual((status, body['code']), (429, 'rate_limited'))
        self.assertGreater(int(resp.getheader('Retry-After')), 0)
        # The owner can still log in, and delete from that login; so can someone else at the same address.
        status, body, _ = self.login('me@example.com')
        self.assertEqual(status, 200)
        self.assertEqual(self.delete(body['token'], 'correct horse')[0], 200)
        self.assertEqual(self.delete(other, 'correct horse')[0], 200)


class TestLog(LoadCase):
    def test_lines_are_short_and_have_no_control_characters(self):
        sock = self.open(b'GET /api/' + b'\x1b[31m\x07\x9b' + b'a' * 60_000 + b' HTTP/1.1\r\nHost: x\r\nCF-Connecting-IP: 1\x1b[0m\r\n\r\n')
        self.assertEqual(answer(sock)[0], 404)
        self.open(b'\x1b' * 50_000 + b'\r\n').recv(1)
        lines = self.log.getvalue().split('\n')
        self.assertGreaterEqual(len(lines), 3)
        for line in lines:
            self.assertLess(len(line), 600)
            self.assertTrue(line.isprintable(), line)
        self.assertIn('404', lines[0])

    def serve(self, folder, prefix='', **env):
        """The real command in a process of its own. Returns its port."""
        log = os.path.join(folder, 'server.err.log')
        # Opened the way launchd does it.
        err = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        proc = subprocess.Popen(['/bin/sh', '-c', prefix + 'exec "$@"', 'sh', sys.executable, os.path.join(app.HERE, 'app.py'),
                                 '--port', '0', '--db', os.path.join(folder, 'db.sqlite3'), '--static', self.static, 'serve'],
                                stdout=subprocess.PIPE, stderr=err, env={**os.environ, 'PYTHONUNBUFFERED': '1', 'TRUST_PROXY': '1', **env})
        os.close(err)

        def stop():
            proc.terminate()
            proc.communicate(timeout=10)
        self.addCleanup(stop)
        self.port = int(re.search(rb':(\d+)/$', proc.stdout.readline().strip()).group(1))
        return log

    def test_total_size_is_capped(self):
        with tempfile.TemporaryDirectory() as folder:
            log = os.path.join(folder, 'server.err.log')
            with open(log, 'w') as fh:
                fh.write('old line\n' * (app.LOG_MAX_BYTES // 9 + 1))
            size = os.path.getsize(log)
            self.serve(folder, LOG_FILE=log)
            for i in range(3):
                self.request('GET', '/api/health?n=%d' % i)
            time.sleep(1)
            self.request('GET', '/api/health?after')
            self.assertEqual(sorted(n for n in os.listdir(folder) if 'log' in n), ['server.err.log', 'server.err.log.1'])
            self.assertEqual(os.path.getsize(log + '.1'), size)     # nothing lost, nothing more added
            with open(log) as fh:
                self.assertEqual(re.findall(r'health\?(\S+)', fh.read()), ['n=0', 'n=1', 'n=2', 'after'])
            # Full again: the older of the two goes.
            with open(log, 'a') as fh:
                fh.write('newer line\n' * (app.LOG_MAX_BYTES // 11 + 1))
            time.sleep(1)
            self.assertLess(os.path.getsize(log), 1000)
            with open(log + '.1') as fh:
                self.assertNotIn('old line', fh.read())

    def test_unfinished_requests_with_256_files(self):
        with tempfile.TemporaryDirectory() as folder:
            self.serve(folder, 'ulimit -Sn 256; ')
            for i in range(130):
                self.open(head('/api/login', 100, '10.0.%d.1' % i))
            time.sleep(0.5)
            for _ in range(3):
                self.assertEqual(self.request('GET', '/api/health')[0], 200)
            self.signup()

    def test_visitors_are_answered_when_the_log_cannot_be_written(self):
        with mock.patch.object(self.log, 'write', side_effect=OSError(28, 'No space left on device')) as write:
            self.assertEqual(self.request('GET', '/api/health')[0], 200)
            self.signup('full-disk@example.com')
        self.assertTrue(write.called)


class TestServerPlist(unittest.TestCase):
    def setUp(self):
        with open(PLIST, 'rb') as fh:
            self.plist = plistlib.load(fh)

    def test_file_limit_is_this_process_only(self):
        # In a LaunchDaemon, launchd.plist(5) says NumberOfFiles also changes the whole Mac's kern.maxfiles.
        for key in ('SoftResourceLimits', 'HardResourceLimits'):
            self.assertNotIn(key, self.plist)
        shell, flag, command = self.plist['ProgramArguments']
        self.assertTrue(command.endswith('exec /usr/bin/python3 /usr/local/daybreak/server/app.py serve'), command)
        limit = int(subprocess.check_output([shell, flag, command.split('exec')[0] + 'ulimit -n']))
        self.assertGreaterEqual(limit, app.MAX_CONNECTIONS * 4 + 100)    # a socket and three database files each

    def test_the_server_rotates_the_file_launchd_opens(self):
        self.assertEqual(self.plist['EnvironmentVariables']['LOG_FILE'], self.plist['StandardErrorPath'])


if __name__ == '__main__':
    unittest.main()
