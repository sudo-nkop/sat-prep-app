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
        store, close, closed = self.server.store, app._Closing.__exit__, []

        def count(*args):
            close(*args)
            closed.append(1)
        with mock.patch.object(store, 'connect', side_effect=store.connect) as connect, \
                mock.patch.object(app._Closing, '__exit__', count):
            for method, path in (('POST', '/api/signup'), ('POST', '/api/login'), ('POST', '/api/logout'),
                                 ('POST', '/api/report'), ('PUT', '/api/progress'), ('DELETE', '/api/account')):
                self.open(head(path, 100, '203.0.113.1', method, token))
            time.sleep(0.5)
            # Only the last two look the login up first.
            self.assertEqual((connect.call_count, len(closed)), (2, 2))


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

    def connection_headers(self, request):
        """The Connection headers of the answer to `request`."""
        resp = http.client.HTTPResponse(self.open(request), method=request.split()[0].decode())
        self.addCleanup(resp.close)
        resp.begin()
        return resp.status, resp.headers.get_all('Connection')

    def test_an_unread_body_is_answered_with_connection_close(self):
        # Without it, a proxy sends the next visitor's request down a connection that is about to close.
        body = b'{"password": "x"}'
        for method, path, status in (
            ('POST', '/api/nosuch', 404), ('PUT', '/api/health', 405), ('GET', '/api/health', 200),
            ('PUT', '/api/progress', 401), ('DELETE', '/api/account', 401), ('OPTIONS', '/api/report', 204),
            ('GET', '/app.js', 200), ('HEAD', '/app.js', 200), ('GET', '/nosuch.js', 404), ('POST', '/app.js', 405),
        ):
            with self.subTest(method=method, path=path):
                self.assertEqual(self.connection_headers(head(path, len(body), '203.0.113.1', method) + body), (status, ['close']))
        for _ in range(3):
            got = self.connection_headers(head('/api/login', len(body), '203.0.113.1') + body)
        self.assertEqual(got, (429, ['close']))

    def test_a_connection_stays_open_when_the_body_was_read(self):
        for method, path, body in (('POST', '/api/logout', b'{}'), ('POST', '/api/login', b'{}'), ('POST', '/api/report', b'nonsense'),
                                   ('GET', '/api/health', b''), ('GET', '/app.js', b'')):
            with self.subTest(path=path):
                sock = self.open(head(path, len(body), '203.0.113.1', method) + body)
                resp = http.client.HTTPResponse(sock)
                self.addCleanup(resp.close)
                resp.begin()
                resp.read()
                self.assertIsNone(resp.getheader('Connection'))
                sock.sendall(head('/api/health', 0, '203.0.113.1', 'GET'))
                self.assertEqual(answer(sock)[0], 200)

    def test_100_continue_does_not_announce_a_close(self):
        request = head('/api/logout', 2, '203.0.113.1').replace(b'Host: x', b'Host: x\r\nExpect: 100-continue')
        sock = self.open(request)
        got = sock.recv(65536)
        self.assertIn(b' 100 ', got)
        self.assertNotIn(b'Connection', got)
        sock.sendall(b'{}')
        self.assertEqual(answer(sock)[0], 200)

    def test_logout_works_whatever_the_body(self):
        for body, length in ((b'nonsense', 8), (b'', 0), (b'', 50_000)):
            token = self.request('POST', '/api/signup', {'birth': '2008-05', 'email': 'a%d@example.com' % length, 'password': 'correct horse'})[1]['token']
            self.assertEqual(answer(self.open(head('/api/logout', length, '203.0.113.1', token=token) + body))[0], 200)
            self.assertEqual(self.request('GET', '/api/account', token=token)[0], 401)

    def test_the_login_is_checked_before_the_body_arrives(self):
        for method, path in (('PUT', '/api/progress'), ('DELETE', '/api/account')):
            sock = self.open(head(path, 10_000, '203.0.113.1', method, 'no such token'))
            sock.settimeout(3)
            status, body = answer(sock)
            self.assertEqual((status, body['code']), (401, 'unauthorized'))

    def test_an_account_deleted_while_the_body_arrives(self):
        token = self.signup()
        body = json.dumps({'data': {'keys': {}}}).encode()
        sock = self.open(head('/api/progress', len(body), '203.0.113.1', 'PUT', token))
        time.sleep(0.3)
        self.assertEqual(self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=token)[0], 200)
        sock.sendall(body)
        self.assertEqual(answer(sock)[0], 401)

    def test_a_content_length_that_is_not_only_digits_is_refused(self):
        for value in ('-5', '+5', '1_0', '5, 5', '0x5', 'five', '\xb2'):
            for method, path in (('POST', '/api/login'), ('POST', '/api/logout'), ('PUT', '/api/progress'), ('GET', '/api/health')):
                with self.subTest(value=value, path=path):
                    sock = self.open(('%s %s HTTP/1.1\r\nHost: x\r\nContent-Length: %s\r\n\r\nhello' % (method, path, value)).encode('latin-1'))
                    status, body = answer(sock)
                    self.assertEqual((status, body['code']), (400, 'bad_request'))
                    self.assertEqual(sock.recv(1), b'')
            self.assertEqual(self.connection_headers(
                ('GET /app.js HTTP/1.1\r\nHost: x\r\nContent-Length: %s\r\n\r\n' % value).encode('latin-1')), (400, ['close']))


class TestConnectionCap(LoadCase):
    def setUp(self):
        super().setUp()
        patch = mock.patch.object(app, 'MAX_CONNECTIONS', 6, create=True)
        patch.start()
        self.addCleanup(patch.stop)

    def health(self):
        self.assertEqual(self.request('GET', '/api/health', headers={'CF-Connecting-IP': '198.51.100.1'})[0], 200)

    @contextlib.contextmanager
    def slow_upload(self):
        """An honest upload that must get through whatever happens meanwhile."""
        token = self.signup()
        body = json.dumps({'data': {'keys': {}}}).encode()
        slow = self.open(head('/api/progress', len(body), '198.51.100.7', 'PUT', token) + body[:5])
        time.sleep(0.2)
        yield token
        slow.sendall(body[5:])
        self.assertEqual((answer(slow) or [None])[0], 200)

    def test_one_address_cannot_push_out_a_slow_upload(self):
        for method, path in (('PUT', '/api/progress'), ('POST', '/api/nosuch'), ('PUT', '/api/health'), ('GET', '/app.js')):
            with self.subTest(path=path), self.slow_upload() as token:
                for _ in range(20):
                    self.open(head(path, 100, '203.0.113.1', method, token))
                    self.health()
                    self.assertLessEqual(len(self.server.open), 6)
            self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=token)

    def test_idle_connections_go_before_an_upload(self):
        with self.slow_upload():
            for i in range(20):
                sock = self.open(head('/api/health', 0, '203.0.113.%d' % i, 'GET'))
                self.assertEqual(answer(sock)[0], 200)

    def test_silent_connections_cannot_push_out_an_upload(self):
        with self.slow_upload():
            for _ in range(20):
                self.open()
            time.sleep(0.2)
            self.health()

    def test_visitors_arriving_together_are_not_dropped_for_being_new(self):
        for i in range(6):
            self.open(head('/api/login', 100, '203.0.113.%d' % i))
        time.sleep(0.2)
        new = [self.open() for _ in range(3)]
        time.sleep(0.2)
        for sock in new:
            sock.sendall(head('/api/health', 0, '198.51.100.1', 'GET'))
            self.assertEqual((answer(sock) or [None])[0], 200)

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


class TestLimiterMemory(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        patch = mock.patch.object(app.time, 'monotonic', lambda: self.now)
        patch.start()
        self.addCleanup(patch.stop)
        self.limiter = app.RateLimiter()

    def count(self):
        return sum(len(entries) for entries in self.limiter.buckets.values())

    def test_entries_go_once_their_window_has_passed(self):
        for i in range(5000):
            self.limiter.hit('login-ip', str(i), (2, 60))
        self.now += 30
        self.limiter.hit('login-ip', '7', (2, 60))
        self.now += 31
        self.limiter.hit('login-ip', 'new', (2, 60))
        self.assertEqual(self.count(), 2)       # 7 still has an event in its window
        self.assertEqual(self.limiter.hit('login-ip', '7', (2, 60)), 0)
        self.assertGreater(self.limiter.hit('login-ip', '7', (2, 60)), 0)

    def test_when_full_nobody_gets_fresh_guesses(self):
        with mock.patch.object(app, 'MAX_LIMIT_ENTRIES', 3, create=True):
            self.assertEqual([self.limiter.hit('login-email', 'victim', (2, 60)) for _ in range(2)], [0, 0])
            self.now += 10
            waits = [self.limiter.hit('login-email', 'flood %d' % i, (2, 60)) for i in range(50)]
            self.assertEqual(waits, [0, 0] + [51] * 48)                                 # until the first entry goes
            self.assertEqual(self.limiter.hit('login-email', 'victim', (2, 60)), 51)    # still over its limit
            self.assertEqual(self.limiter.hit('login-email', 'flood 0', (2, 60)), 0)    # known: goes on as usual
            self.assertEqual(self.count(), 3)
            self.assertEqual(self.limiter.hit('signup', 'someone', (2, 60)), 0)         # other limits have room of their own
            self.now += 51
            self.assertEqual(self.limiter.hit('login-email', 'someone', (2, 60)), 0)

    def test_a_hit_is_fast_with_many_entries(self):
        started = time.perf_counter()
        for i in range(app.MAX_LIMIT_ENTRIES + 50_000):
            self.now += 0.001
            self.limiter.hit('login-ip', str(i), (10, 60))
        self.assertLess(time.perf_counter() - started, 5)
        self.assertLess(self.count(), 60_100)


class TestLimiterKeys(LoadCase):
    cfg_overrides = {'trust_proxy': True, 'rate_login': (1, 60)}      # and 2 per email

    def login(self, email):
        self.logins = getattr(self, 'logins', 0) + 1
        return self.request('POST', '/api/login', {'email': email, 'password': 'wrong pass'},
                            headers={'CF-Connecting-IP': '203.0.113.%d' % self.logins})[0]

    def test_long_emails_make_short_keys_and_never_share_one(self):
        for start, end in (('x' * 12_000, '@example.com'), ('', '@example.com')):
            emails = [start + name + end for name in ('jos\u00e9', 'jos\u00e8', 'jos')]
            self.assertEqual([self.login(e) for e in emails * 2], [401] * 6)
            self.assertEqual(self.login(emails[0]), 429)
        keys = [key for entries in self.server.limiter.buckets.values() for key in entries]
        self.assertGreater(len(keys), 6)
        self.assertLessEqual(max(map(len, keys)), 64)


class TestTunnelLog(unittest.TestCase):
    def test_cloudflared_rotates_its_own_log_and_launchd_keeps_no_second_copy(self):
        deploy = os.path.join(app.REPO, 'deploy')
        with open(os.path.join(deploy, 'cloudflared', 'com.daybreak.cloudflared.plist'), 'rb') as fh:
            plist = plistlib.load(fh)
        args = plist['ProgramArguments']
        folder = args[args.index('--log-directory') + 1]        # cloudflared.log: 1 MB, and 5 older ones
        self.assertLess(args.index('--log-directory'), args.index('run'))
        self.assertNotIn('--logfile', args)                     # would win, and never rotates
        # cloudflared also writes everything to stderr, whatever its options.
        self.assertEqual((plist['StandardOutPath'], plist['StandardErrorPath']), ('/dev/null', '/dev/null'))
        with open(os.path.join(deploy, 'mac-install.sh')) as fh:
            script = fh.read()
        self.assertIn('LOG_DIR="%s"\n' % folder, script)
        self.assertIn("grep 'Registered tunnel connection' $LOG_DIR/cloudflared.log", script)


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
