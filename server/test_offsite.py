"""Tests for server/offsite.py, against a local stand-in for R2. Nothing here uses the internet.

OFFSITE_TEST_OPENSSL=/path/to/openssl runs them with another openssl (macOS has LibreSSL 3.3.6)."""

import base64
import fcntl
import hashlib
import hmac
import http.client
import http.server
import io
import json
import os
import re
import resource
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app  # noqa: E402
import offsite  # noqa: E402

REAL_CONNECT = offsite.connect
offsite.connect = None      # whatever a test forgets, nothing can reach the real R2
offsite.OPENSSL = os.environ.get('OFFSITE_TEST_OPENSSL', offsite.OPENSSL)
R2 = {'bucket': 'daybreak-test', 'account_id': '0123456789abcdef' * 2,
      'access_key_id': 'testaccesskeyid0', 'secret_access_key': 'testSecretAccessKey/+='}
NAME = 'daily/20260101-000000Z.enc'
HOST = R2['account_id'] + '.r2.cloudflarestorage.com'


class FakeR2(http.server.BaseHTTPRequestHandler):
    """PUT, GET and list, streamed to files. Checks each signature with its own code, not offsite.py's."""
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def signature_ok(self, payload_sha):
        m = re.fullmatch(r'AWS4-HMAC-SHA256 Credential=([^/]+)/(\d{8})/auto/s3/aws4_request, '
                         r'SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})', self.headers.get('Authorization', ''))
        if not m or m[1] != R2['access_key_id'] or self.headers['Host'] != HOST:
            return False
        path, _, query = self.path.partition('?')
        names = m[3].split(';')
        canonical = '\n'.join([self.command, path, '&'.join(sorted(query.split('&')))]
                              + ['%s:%s' % (n, self.headers[n]) for n in names] + ['', m[3], payload_sha])
        text = '\n'.join(['AWS4-HMAC-SHA256', self.headers['x-amz-date'], m[2] + '/auto/s3/aws4_request',
                          hashlib.sha256(canonical.encode()).hexdigest()])
        key = ('AWS4' + R2['secret_access_key']).encode()
        for part in (m[2], 'auto', 's3', 'aws4_request', text):
            key = hmac.new(key, part.encode(), 'sha256').digest()
        return hmac.compare_digest(key.hex(), m[4]) and 'host' in names and 'x-amz-date' in names

    def answer(self, status, body=b'', length=None):
        self.send_response(status)
        self.send_header('Content-Length', str(len(body) if length is None else length))
        self.end_headers()
        self.wfile.write(body)

    def refuse(self, status, code):
        self.close_connection = True
        self.answer(status, ('<?xml version="1.0"?><Error><Code>%s</Code><Message>%s %s</Message></Error>'
                             % (code, R2['access_key_id'], R2['secret_access_key'])).encode())

    def handle_request(self):
        s = self.server
        path, _, query = self.path.partition('?')
        key = urllib.parse.unquote(path)[len('/' + R2['bucket']):].lstrip('/')
        s.seen.append((self.command, key))
        if s.failures:
            failure = s.failures.pop(0)
            if failure == 'drop':                    # hang up partway through the upload
                self.rfile.read(1000)
                self.close_connection = True
                self.connection.close()
                return
            return self.refuse(*failure)
        sent = time.strptime(self.headers['x-amz-date'], '%Y%m%dT%H%M%SZ')
        if abs(time.mktime(sent) - time.mktime(time.gmtime(s.now()))) > 900:
            return self.refuse(403, 'RequestTimeTooSkewed')
        digest, left = hashlib.sha256(), int(self.headers.get('Content-Length', 0))
        name = os.path.join(s.folder, key.replace('/', '__'))
        with open(name + '.new', 'wb') as f:
            while left:
                chunk = self.rfile.read(min(left, 1 << 16))
                left -= len(chunk)
                digest.update(chunk)
                f.write(chunk)
        if self.headers['x-amz-content-sha256'] != digest.hexdigest() or not self.signature_ok(digest.hexdigest()):
            return self.refuse(403, 'SignatureDoesNotMatch')
        if self.command == 'PUT':
            os.replace(name + '.new', name)
            return self.answer(200)
        os.remove(name + '.new')
        if not key:
            q = urllib.parse.parse_qs(query)
            keys = sorted(n.replace('__', '/') for n in os.listdir(s.folder))
            keys = [k for k in keys if k.startswith(q['prefix'][0]) and k > q.get('continuation-token', [''])[0]]
            page = keys[:2]                          # small pages, so listing has to follow them
            more = len(keys) > len(page)
            return self.answer(200, ('<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">%s%s'
                                     '</ListBucketResult>' % (
                                         ''.join('<Contents><Key>%s</Key><Size>%d</Size></Contents>' % (
                                             k, os.path.getsize(os.path.join(s.folder, k.replace('/', '__')))) for k in page),
                                         '<NextContinuationToken>%s</NextContinuationToken>' % page[-1] if more else ''
                                     )).encode())
        if not os.path.exists(name):
            return self.refuse(404, 'NoSuchKey')
        size = os.path.getsize(name)
        self.send_response(200)
        self.send_header('Content-Length', str(size))
        self.end_headers()
        with open(name, 'rb') as f:
            shutil.copyfileobj(f if not s.cut_downloads else io.BytesIO(f.read(size // 2)), self.wfile)
        self.close_connection = s.cut_downloads

    do_GET = do_PUT = handle_request


class OffsiteCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = os.path.join(tmp.name, 'data')
        self.backups = os.path.join(self.data, 'backups')
        self.folder = os.path.join(self.data, 'offsite')
        self.bucket = os.path.join(tmp.name, 'bucket')
        for d in (self.backups, self.bucket):
            os.makedirs(d)
        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FakeR2)
        self.server.handle_error = lambda *a: None
        self.server.folder, self.server.seen, self.server.failures = self.bucket, [], []
        self.server.now, self.server.cut_downloads = time.time, False
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.waits = []
        self.patch('connect', lambda host: http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=20))
        self.patch('RETRY_WAITS', (0, 0, 0))
        self.patch('RESERVE', 0)
        self.addCleanup(self.let_uploads_finish)     # last, so it runs before the patches above are undone

    def let_uploads_finish(self):
        """A login upload still writes its status after its object is in the bucket."""
        lock = os.path.join(self.folder, 'lock')
        if os.path.exists(lock):
            with open(lock) as f:
                fcntl.flock(f, fcntl.LOCK_EX)

    def patch(self, name, value):
        p = mock.patch.object(offsite, name, value)
        p.start()
        self.addCleanup(p.stop)

    def configure(self):
        os.makedirs(self.folder, 0o700, exist_ok=True)
        offsite.save_private(os.path.join(self.folder, 'settings.json'), json.dumps(R2))
        self.key = offsite.new_key()
        offsite.save_private(os.path.join(self.folder, 'recovery-key'), self.key + '\n')

    def backup(self, kind='daily', when=None, text='student@example.com'):
        when = when or time.time()
        path = os.path.join(self.backups, 'daybreak-%s-%s-000000Z.sqlite3' % (kind, time.strftime('%Y%m%d-%H%M%S', time.gmtime(when))))
        db = sqlite3.connect(path)
        db.execute('CREATE TABLE users (email TEXT)')
        db.executemany('INSERT INTO users VALUES (?)', [(text,)] * 500)
        db.commit()
        db.close()
        os.utime(path, (when, when))
        return path

    def quiet(self, fn, *args):
        """Runs fn and returns everything it printed or logged."""
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(out):
            fn(*args)
        return out.getvalue()

    def cli(self, *args, typed=(), hidden=()):
        out = io.StringIO()
        code = 0
        with redirect_stdout(out), redirect_stderr(out), \
                mock.patch('builtins.input', side_effect=list(typed)), \
                mock.patch('getpass.getpass', side_effect=list(hidden)):
            try:
                offsite.main(['--data', self.data] + list(args))
            except SystemExit as e:
                code = e.code
        return code, out.getvalue() + (str(code) if isinstance(code, str) else '')

    def objects(self):
        return sorted(n.replace('__', '/') for n in os.listdir(self.bucket) if not n.endswith('.new'))

    def stored(self, name):
        return os.path.join(self.bucket, name.replace('/', '__'))

    def wait_for(self, check, seconds=10):
        end = time.monotonic() + seconds
        while not check():
            self.assertLess(time.monotonic(), end, 'timed out')
            time.sleep(0.02)


class SignatureTest(unittest.TestCase):
    """The four worked examples in AWS's "Signature Calculations for the Authorization Header"."""
    def sign(self, method, path, query, headers, payload=b''):
        sha = hashlib.sha256(payload).hexdigest()
        headers = dict(headers, Host='examplebucket.s3.amazonaws.com',
                       **{'x-amz-date': '20130524T000000Z', 'x-amz-content-sha256': sha})
        return offsite.signature(method, path, query, headers, sha, 'AKIAIOSFODNN7EXAMPLE',
                                 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'us-east-1')

    def test_get_object(self):
        self.assertEqual(
            self.sign('GET', '/test.txt', '', {'Range': 'bytes=0-9'}),
            'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, '
            'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, '
            'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')

    def test_put_object(self):
        got = self.sign('PUT', '/test%24file.text', '', {'Date': 'Fri, 24 May 2013 00:00:00 GMT',
                                                         'x-amz-storage-class': 'REDUCED_REDUNDANCY'},
                        b'Welcome to Amazon S3.')
        self.assertIn('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd', got)

    def test_bucket_lifecycle(self):
        self.assertIn('Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543',
                      self.sign('GET', '/', 'lifecycle=', {}))

    def test_list_objects(self):
        self.assertIn('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
                      self.sign('GET', '/', 'max-keys=2&prefix=J', {}))


class CryptoTest(OffsiteCase):
    def setUp(self):
        super().setUp()
        self.key = offsite.new_key()
        self.source = self.backup()
        self.enc = os.path.join(self.data, 'x.enc')
        self.out = os.path.join(self.data, 'x.out')
        offsite.encrypt(self.source, self.enc, self.key, NAME)

    def test_round_trip_and_nothing_readable(self):
        with open(self.enc, 'rb') as f:
            data = f.read()
        self.assertNotIn(b'student@', data)
        self.assertNotIn(b'SQLite', data)
        self.assertNotIn(b'daybreak-daily', data)
        self.assertLess(len(data), os.path.getsize(self.source))      # compressed
        offsite.decrypt(self.enc, self.out, self.key, NAME)
        with open(self.out, 'rb') as a, open(self.source, 'rb') as b:
            self.assertEqual(a.read(), b.read())

    def test_same_file_never_encrypts_the_same_way(self):
        other = os.path.join(self.data, 'y.enc')
        offsite.encrypt(self.source, other, self.key, NAME)
        with open(self.enc, 'rb') as a, open(other, 'rb') as b:
            a, b = a.read(), b.read()
        self.assertEqual(len(a), len(b))
        self.assertNotEqual(a[8:24], b[8:24])        # openssl's salt
        self.assertNotEqual(a[24:40], b[24:40])      # first block: the key and IV differ
        self.assertNotEqual(a[-64:-32], b[-64:-32])  # our salt

    def refused(self, key=None, name=NAME):
        with mock.patch.object(offsite, 'openssl', side_effect=AssertionError('decrypted before checking')):
            with self.assertRaises(offsite.OffsiteError) as e:
                offsite.decrypt(self.enc, self.out, key or self.key, name)
        self.assertFalse(os.path.exists(self.out))
        return str(e.exception)

    def test_wrong_key(self):
        self.assertIn('recovery key', self.refused(offsite.new_key()))

    def test_copy_under_another_name_is_refused(self):
        self.assertIn('renamed', self.refused(name='daily/20260102-000000Z.enc'))
        self.refused(name=NAME.replace('daily', 'login'))

    def test_any_changed_byte_is_refused(self):
        with open(self.enc, 'rb') as f:
            good = f.read()
        for at in (0, 8, 20, len(good) // 2, len(good) - 70, len(good) - 40, len(good) - 1):
            with open(self.enc, 'wb') as f:
                f.write(good[:at] + bytes([good[at] ^ 1]) + good[at + 1:])
            self.refused()

    def test_cut_off_or_longer_file_is_refused(self):
        with open(self.enc, 'rb') as f:
            good = f.read()
        for bad in (b'', good[:10], good[:-1], good[:-16], good[:len(good) // 2], good + b'x', good[-72:]):
            with open(self.enc, 'wb') as f:
                f.write(bad)
            self.refused()

    def test_key_typed_loosely_and_typos(self):
        self.assertEqual(offsite.parse_key(' ' + self.key.lower().replace('-', ' ') + '\n'), offsite.parse_key(self.key))
        self.assertEqual(len(offsite.parse_key(self.key)), 35)
        for bad in ('', self.key[:-1], self.key + 'A', '1' + self.key[1:], '\u00e9' + self.key[1:]):
            with self.assertRaises(offsite.OffsiteError) as e:
                offsite.parse_key(bad)
            self.assertNotIn(self.key[5:20], str(e.exception))

    def test_silent_openssl_write_failure_is_noticed(self):
        # LibreSSL 3.3.6 exits 0 when the disk fills up, so a short file must be caught by its length.
        fake = os.path.join(self.data, 'openssl')
        with open(fake, 'w') as f:
            f.write('#!/bin/sh\n"%s" "$@" | head -c 100\ncat >/dev/null\nexit 0\n' % offsite.OPENSSL)
        os.chmod(fake, 0o755)
        with mock.patch.object(offsite, 'OPENSSL', fake), self.assertRaises(offsite.OffsiteError):
            offsite.encrypt(self.source, self.enc, self.key, NAME)

    def test_openssl_missing(self):
        with mock.patch.object(offsite, 'OPENSSL', '/nonexistent/openssl'), self.assertRaises(offsite.OffsiteError) as e:
            offsite.encrypt(self.source, self.enc, self.key, NAME)
        self.assertIn('openssl', str(e.exception))


class SendTest(OffsiteCase):
    def setUp(self):
        super().setUp()
        self.configure()

    def test_daily_upload_then_restore(self):
        path = self.backup(when=1766456386)
        self.assertEqual(self.quiet(offsite.backup_finished, path, 'daily'), '')
        self.assertEqual(self.objects(), ['daily/20251223-021946Z.enc'])
        self.assertEqual(sorted(os.listdir(self.folder)), ['lock', 'recovery-key', 'settings.json', 'status.json'])
        for name in os.listdir(self.folder):
            self.assertEqual(os.stat(os.path.join(self.folder, name)).st_mode & 0o777, 0o600, name)
        dest = os.path.join(self.data, 'back.sqlite3')
        code, out = self.cli('restore', 'daily/20251223-021946Z.enc', dest, hidden=[self.key])
        self.assertEqual(code, 0, out)
        with open(dest, 'rb') as a, open(path, 'rb') as b:
            self.assertEqual(a.read(), b.read())
        self.assertEqual(os.stat(dest).st_mode & 0o777, 0o600)

    def test_never_deletes(self):
        self.quiet(offsite.backup_finished, self.backup(), 'daily')
        self.assertEqual({m for m, _ in self.server.seen}, {'PUT'})

    def test_a_killed_upload_leaves_nothing_readable(self):
        path = self.backup()
        child = '''
import os, sys
sys.path.insert(0, sys.argv[1])
import offsite
offsite.RESERVE, offsite.OPENSSL, real = 0, sys.argv[3], offsite.packed
offsite.packed = lambda f: (piece for piece in list(real(f)) + [None] if piece is not None or os._exit(0))
offsite.backup_finished(sys.argv[2], 'daily')
os._exit(1)
'''
        subprocess.run([sys.executable, '-c', child, os.path.dirname(os.path.abspath(offsite.__file__)), path, offsite.OPENSSL],
                       check=True)
        self.assertEqual(sorted(os.listdir(self.folder)), ['lock', 'recovery-key', 'settings.json', 'upload'])
        time.sleep(0.2)                              # openssl sees the end of its input and finishes
        with open(os.path.join(self.folder, 'upload'), 'rb') as f:
            self.assertIn(f.read(8), (b'', b'Salted__'))

    def test_not_set_up_does_nothing(self):
        shutil.rmtree(self.folder)
        path = self.backup()
        threads = threading.active_count()
        for kind in ('daily', 'login'):
            self.assertEqual(self.quiet(offsite.backup_finished, path, kind), '')
        self.assertEqual(self.quiet(offsite.resume, os.path.join(self.data, 'daybreak.sqlite3')), '')
        self.assertFalse(os.path.exists(self.folder))
        self.assertEqual(threading.active_count(), threads)
        self.assertIn('not set up', self.cli('status')[1])

    def test_network_failure_partway_is_retried(self):
        self.server.failures = ['drop', (503, 'SlowDown')]
        big = self.backup(text=base64.b64encode(os.urandom(4000)).decode())
        self.assertEqual(self.quiet(offsite.backup_finished, big, 'daily'), '')
        self.assertEqual(len(self.server.seen), 3)
        self.assertEqual(len(self.objects()), 1)

    def test_gives_up_with_one_clean_line_then_next_backup_works(self):
        self.server.failures = ['drop'] * 4
        waits = []
        with mock.patch.object(offsite, 'RETRY_WAITS', (1, 2, 3)), mock.patch.object(offsite.time, 'sleep', waits.append):
            log = self.quiet(offsite.backup_finished, self.backup(when=time.time() - 60), 'daily')
        self.assertEqual(waits, [1, 2, 3])
        self.assertEqual(len(log.splitlines()), 1, log)
        self.assertIn('Off-Mac copy failed', log)
        self.assertIn('failed', self.cli('status')[1])
        self.assertFalse([n for n in os.listdir(self.folder) if n.startswith('upload')])
        self.assertEqual(self.quiet(offsite.backup_finished, self.backup(), 'daily'), '')
        self.assertNotIn('failed', self.cli('status')[1])

    def test_nothing_listening(self):
        self.server.shutdown()
        self.server.server_close()
        self.assertEqual(len(self.quiet(offsite.backup_finished, self.backup(), 'daily').splitlines()), 1)

    def test_refusals_are_not_retried_and_leak_nothing(self):
        for n, (status, code) in enumerate(((403, 'SignatureDoesNotMatch'), (403, 'AccessDenied'), (404, 'NoSuchBucket'))):
            self.server.failures, self.server.seen[:] = [(status, code)], []
            log = self.quiet(offsite.backup_finished, self.backup(when=time.time() - 100 * n), 'daily')
            self.assertIn(code, log)
            self.assertEqual(len(log.splitlines()), 1)
            self.assertEqual(len(self.server.seen), 1)
            self.assert_no_secrets(log)

    def assert_no_secrets(self, text):
        raw = offsite.parse_key(self.key)
        for secret in (self.key, self.key.replace('-', ''), raw.hex(), R2['secret_access_key'], R2['access_key_id'],
                       R2['account_id'], 'student@'):
            self.assertNotIn(secret, text)

    def test_refused_before_a_large_upload_ends_still_says_why(self):
        self.server.failures = [(403, 'AccessDenied')]
        big = self.backup(text=base64.b64encode(os.urandom(20000)).decode())
        self.assertIn('AccessDenied', self.quiet(offsite.backup_finished, big, 'daily'))

    def test_wrong_clock(self):
        self.server.now = lambda: time.time() + 3 * 3600
        with mock.patch.object(FakeR2, 'date_time_string', lambda h, t=None: http.server.BaseHTTPRequestHandler.date_time_string(h, h.server.now())):
            log = self.quiet(offsite.backup_finished, self.backup(), 'daily')
        self.assertIn('clock', log)
        self.assertIn('180 minutes slow', log)
        self.assertEqual(len(self.server.seen), 1)

    def test_low_disk_space_uploads_nothing(self):
        with mock.patch.object(offsite, 'RESERVE', 1 << 60):
            self.assertIn('disk space', self.quiet(offsite.backup_finished, self.backup(), 'daily'))
        self.assertEqual(self.server.seen, [])

    def test_disk_full_while_encrypting(self):
        path = self.backup(text=base64.b64encode(os.urandom(2000)).decode())
        size = offsite.encrypt(path, os.path.join(self.data, 'x'), self.key, NAME)[1]
        soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
        for limit in (1000, size - offsite.TRAILER - 1, size - 1):   # early, at the end, adding the trailer
            resource.setrlimit(resource.RLIMIT_FSIZE, (limit, hard))
            try:
                log = self.quiet(offsite.backup_finished, path, 'daily')
            finally:
                resource.setrlimit(resource.RLIMIT_FSIZE, (soft, hard))
            self.assertEqual(len(log.splitlines()), 1, log)
            self.assertFalse([n for n in os.listdir(self.folder) if n.startswith('upload')])
        self.assertEqual(self.server.seen, [])

    def test_backup_file_gone(self):
        log = self.quiet(offsite.backup_finished, os.path.join(self.backups, 'gone.sqlite3'), 'daily')
        self.assertEqual(len(log.splitlines()), 1)

    def test_broken_settings_never_raise(self):
        for name in ('settings.json', 'recovery-key'):
            self.configure()
            with open(os.path.join(self.folder, name), 'w') as f:
                f.write('SECRETGARBAGE')
            log = self.quiet(offsite.backup_finished, self.backup(when=time.time() - 100 * len(name)), 'daily')
            self.assertEqual(len(log.splitlines()), 1)
            self.assertNotIn('SECRETGARBAGE', log)

    def test_no_secret_in_arguments_or_environment_of_openssl(self):
        seen = os.path.join(self.data, 'seen')
        spy = os.path.join(self.data, 'openssl')
        with open(spy, 'w') as f:
            f.write('#!/bin/sh\necho "$@" >> "%s"\nenv >> "%s"\nexec "%s" "$@"\n' % (seen, seen, offsite.OPENSSL))
        os.chmod(spy, 0o755)
        with mock.patch.object(offsite, 'OPENSSL', spy), mock.patch.dict(os.environ, ADMIN_TOKEN='admin-secret'), \
                mock.patch.object(offsite, 'openssl', wraps=offsite.openssl) as calls:
            self.quiet(offsite.backup_finished, self.backup(), 'daily')
            code, _ = self.cli('restore', self.objects()[0], os.path.join(self.data, 'r'), hidden=[self.key])
        self.assertEqual(code, 0)
        with open(seen) as f:
            text = f.read()
        self.assertEqual(text.count('-pass fd:'), 2)
        self.assert_no_secrets(text)
        self.assertNotIn('admin-secret', text)
        for call in calls.call_args_list:            # the per-file key too
            self.assertNotIn(call[0][1], text)

    def test_certificate_is_checked(self):
        import ssl
        mock.patch.stopall()
        cert = os.path.join(self.data, 'cert.pem')
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
                        '-addext', 'subjectAltName=DNS:localhost', '-keyout', cert + '.key', '-out', cert],
                       check=True, capture_output=True)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, cert + '.key')
        tls = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FakeR2)
        tls.handle_error = lambda *a: None
        tls.seen = []
        tls.socket = ctx.wrap_socket(tls.socket, server_side=True)
        threading.Thread(target=tls.serve_forever, daemon=True).start()
        self.addCleanup(tls.server_close)
        self.addCleanup(tls.shutdown)
        with mock.patch.object(offsite, 'connect', lambda host: REAL_CONNECT('localhost:%d' % tls.server_port)):
            with self.assertRaises(offsite.OffsiteError) as e:
                offsite.list_objects(R2, 'daily/')
        self.assertIn('certificate', str(e.exception))
        self.assertEqual(tls.seen, [])


class StatusTest(OffsiteCase):
    def setUp(self):
        super().setUp()
        self.configure()

    def status(self):
        code, out = self.cli('status')
        self.assertIn(code, (0, None), out)
        return out

    def test_shows_what_is_in_the_bucket(self):
        now = time.time()
        for kind, ago in (('daily', 90000), ('daily', 3600), ('login', 7200)):
            path = self.backup(kind, now - ago)
            offsite.send(self.folder, kind, lambda: path)
        out = self.status()
        self.assertRegex(out, r'Newest daily copy in R2: daily/\S+ \(1 hour ago, \S+ KB\)')
        self.assertRegex(out, r'Newest login copy in R2: login/\S+ \(2 hours ago, ')
        self.assertNotIn('WARNING', out)
        self.assertNotIn('failed', out)

    def test_emptied_bucket(self):
        self.quiet(offsite.backup_finished, self.backup(), 'daily')
        os.remove(self.stored(self.objects()[0]))
        out = self.status()
        self.assertIn('Newest daily copy in R2: none', out)
        self.assertIn('WARNING', out)
        self.assertIn("isn't the last one this Mac uploaded", out)

    def test_old_missing_or_future_daily_is_a_warning(self):
        self.assertIn('WARNING: no daily copy from the last 48 hours', self.status())
        for when, warns in ((time.time() - 49 * 3600, True), (time.time() - 47 * 3600, False), (time.time() + 86400, True)):
            for name in self.objects():
                os.remove(self.stored(name))
            self.quiet(offsite.backup_finished, self.backup(when=when), 'daily')
            self.assertEqual('WARNING' in self.status(), warns)

    def test_each_kind_keeps_its_own_failure(self):
        self.server.failures = [(403, 'AccessDenied')]
        self.quiet(offsite.backup_finished, self.backup(when=time.time() - 60), 'daily')
        login = self.backup('login')
        offsite.send(self.folder, 'login', lambda: login)
        self.assertIn('The latest daily upload failed', self.status())
        self.quiet(offsite.backup_finished, self.backup(), 'daily')
        self.assertNotIn('failed', self.status())

    def test_bucket_out_of_reach(self):
        self.server.failures = [(503, 'SlowDown')]
        code, out = self.cli('status')
        self.assertIn('SlowDown', str(code))

    def test_unreadable_settings_are_not_called_missing(self):
        for command in (['status'], ['list'], ['restore', NAME, os.path.join(self.data, 'x')]):
            with mock.patch('builtins.open', side_effect=PermissionError(13, 'Permission denied')):
                code, out = self.cli(*command)
            self.assertNotIn(code, (0, None))
            self.assertIn("can't read", out)
            self.assertNotIn('not set up', out)


class LoginTest(OffsiteCase):
    def setUp(self):
        super().setUp()
        self.configure()
        self.addCleanup(offsite._login_copies.clear)

    def test_many_logins_one_upload_then_the_latest(self):
        self.patch('LOGIN_EVERY', 1.5)
        now = int(time.time()) - 1000
        first = self.backup('login', now)
        start = time.monotonic()
        offsite.backup_finished(first, 'login')
        self.assertLess(time.monotonic() - start, 0.5)
        self.wait_for(lambda: len(self.objects()) == 1)
        paths = [self.backup('login', now + n) for n in (10, 20, 30)]
        for p in paths:
            offsite.backup_finished(p, 'login')
        time.sleep(0.5)
        self.assertEqual(len(self.objects()), 1)     # still inside the interval
        self.wait_for(lambda: len(self.objects()) == 2)
        self.assertGreaterEqual(time.monotonic() - start, 1.4)
        self.assertEqual(self.objects()[1], offsite.object_name(paths[-1], 'login'))
        time.sleep(0.3)
        self.assertEqual(len(self.server.seen), 2)

    def test_interval_survives_a_restart_and_a_clock_set_back(self):
        offsite.save_private(os.path.join(self.folder, 'status.json'), json.dumps({'login_started': time.time() - 300}))
        self.assertAlmostEqual(offsite.login_wait(self.folder), 600, delta=2)
        offsite.save_private(os.path.join(self.folder, 'status.json'), json.dumps({'login_started': time.time() + 86400}))
        self.assertAlmostEqual(offsite.login_wait(self.folder), 900, delta=2)
        offsite.save_private(os.path.join(self.folder, 'status.json'), 'garbage')
        self.assertEqual(offsite.login_wait(self.folder), 0)

    def test_failed_upload_counts_toward_the_interval(self):
        self.server.failures = [(403, 'AccessDenied')]
        self.quiet(lambda: (offsite.backup_finished(self.backup('login'), 'login'),
                            self.wait_for(lambda: offsite.load_status(self.folder).get('failures'))))
        self.assertGreater(offsite.login_wait(self.folder), 890)

    def test_resume_uploads_a_backup_left_waiting(self):
        now = int(time.time()) - 100
        db = os.path.join(self.data, 'daybreak.sqlite3')
        sent = self.backup('login', now)
        offsite.save_private(os.path.join(self.folder, 'status.json'),
                             json.dumps({'login': {'object': offsite.object_name(sent, 'login')}}))
        offsite.resume(db)
        time.sleep(0.2)
        self.assertEqual(self.objects(), [])         # already uploaded
        newer = self.backup('login', now + 5)
        for name in (newer + '.partial', os.path.join(self.backups, 'restored-20991231-235959.sqlite3')):
            shutil.copy(newer, name)                 # never uploaded: unfinished, or the owner's own
        offsite.resume(db)
        self.wait_for(lambda: self.objects() == [offsite.object_name(newer, 'login')])

    def test_log_that_cannot_be_written_does_not_end_the_uploads(self):
        class FullDisk:
            def write(self, text):
                raise OSError(28, 'No space left on device')
        self.patch('LOGIN_EVERY', 0.2)
        self.server.failures = [(403, 'AccessDenied')]
        now = int(time.time()) - 100
        with redirect_stderr(FullDisk()):
            offsite.backup_finished(self.backup('login', now), 'login')
            self.wait_for(lambda: offsite.load_status(self.folder).get('failures'))
            offsite.backup_finished(os.path.join(self.backups, 'gone.sqlite3'), 'daily')
            time.sleep(0.2)
        offsite.backup_finished(self.backup('login', now + 5), 'login')
        self.wait_for(lambda: len(self.objects()) == 1)

    def test_daily_and_login_do_not_block_each_other(self):
        offsite.backup_finished(self.backup('login'), 'login')
        self.quiet(offsite.backup_finished, self.backup('daily'), 'daily')
        self.wait_for(lambda: len(self.objects()) == 2)
        self.wait_for(lambda: {'daily', 'login'} <= set(offsite.load_status(self.folder)))


class JoinTest(OffsiteCase):
    """app.py hands over its own finished backups, and nothing else."""
    def setUp(self):
        super().setUp()
        self.configure()
        self.addCleanup(offsite._login_copies.clear)
        for name, value in (('BACKUP_RESERVE', 0), ('LOGIN_BACKUP_PAUSE', 0)):
            p = mock.patch.object(app, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.db = os.path.join(self.data, 'daybreak.sqlite3')
        app.Store(self.db)

    def test_daily(self):
        self.quiet(app.main, ['--db', self.db, 'backup', '--daily'])
        self.assertEqual([o[:6] for o in self.objects()], ['daily/'])

    def test_own_backup_stays_on_the_mac(self):
        self.quiet(app.main, ['--db', self.db, 'backup', os.path.join(self.backups, 'mine.sqlite3')])
        self.assertEqual(self.server.seen, [])

    def test_login_and_one_left_waiting_by_the_last_run(self):
        self.backup('login', time.time() - 100)
        backups = app.LoginBackups(self.db)
        self.addCleanup(backups.stop)
        self.wait_for(lambda: len(self.objects()) == 1)
        self.patch('LOGIN_EVERY', 0)
        backups.request()
        self.wait_for(lambda: len(self.objects()) == 2)
        self.assertEqual({o[:6] for o in self.objects()}, {'login/'})


class RestoreTest(OffsiteCase):
    def test_renamed_old_copy(self):
        old = self.backup(when=time.time() - 20 * 86400)
        self.quiet(offsite.backup_finished, old, 'daily')
        os.replace(self.stored(offsite.object_name(old, 'daily')), self.stored(self.object))
        self.failed('renamed')

    def test_shows_the_date_and_warns_if_old(self):
        out = self.cli('restore', self.object, self.dest, hidden=[self.key])[1]
        self.assertRegex(out, r'This copy was made \d{4}-\d\d-\d\d \d\d:\d\d UTC, \d minutes? ago')
        self.assertNotIn('WARNING', out)
        old = self.backup(when=time.time() - 20 * 86400)
        self.quiet(offsite.backup_finished, old, 'daily')
        out = self.cli('restore', offsite.object_name(old, 'daily'), self.dest + '2', hidden=[self.key])[1]
        self.assertIn('20 days ago', out)
        self.assertLess(out.index('WARNING'), out.index('Restored'))

    def test_download_size_is_limited(self):
        with mock.patch.object(offsite, 'MAX_UPLOAD', 100):
            self.failed('too large')

    def test_free_space_is_kept(self):
        with mock.patch.object(offsite, 'RESERVE', 1 << 60):
            self.failed('disk space')
        free = shutil.disk_usage(self.data).free
        real, calls = offsite.shutil.disk_usage, []

        def shrinking(path):                         # enough for the download, not for the decrypted file
            calls.append(path)
            return real(path)._replace(free=free if len(calls) < 2 else 0)
        with mock.patch.object(offsite.shutil, 'disk_usage', shrinking), mock.patch.object(offsite, 'RESERVE', 1):
            self.failed('disk space')

    def test_dropped_connection_leaves_no_readable_file(self):
        with mock.patch.object(offsite, 'check_database', lambda p: os.kill(os.getpid(), 1)):
            self.failed('Stopped')

    def setUp(self):
        super().setUp()
        self.configure()
        self.quiet(offsite.backup_finished, self.backup(), 'daily')
        self.object = self.objects()[0]
        self.dest = os.path.join(self.data, 'restored.sqlite3')

    def failed(self, expect, *args, **kw):
        before = sorted(os.listdir(self.data))
        code, out = self.cli('restore', *(args or (self.object, self.dest)), **dict({'hidden': [self.key]}, **kw))
        self.assertNotIn(code, (0, None))
        self.assertIn(expect, out)
        self.assertNotIn('Traceback', out)
        self.assertEqual(sorted(os.listdir(self.data)), before)

    def test_on_another_computer(self):
        shutil.rmtree(self.folder)
        typed = [R2['bucket'], R2['account_id'], R2['access_key_id']]
        code, out = self.cli('list', typed=typed, hidden=[R2['secret_access_key']])
        self.assertIn(self.object, out)
        code, out = self.cli('restore', self.object, self.dest, typed=typed, hidden=[R2['secret_access_key'], self.key])
        self.assertEqual(code, 0, out)
        db = sqlite3.connect(self.dest)
        self.assertEqual(db.execute('SELECT COUNT(*) FROM users').fetchone(), (500,))
        db.close()
        self.assertFalse(os.path.exists(self.folder))
        self.assertNotIn(self.key, out)

    def test_list_follows_pages_and_shows_only_copies(self):
        for name in ('daily/20260101-000000Z.enc', 'daily/20260102-000000Z.enc', 'daily/other.txt',
                     'login/20260103-000000Z.enc', 'check/setup.enc'):
            with open(self.stored(name), 'w'):
                pass
        code, out = self.cli('list')
        self.assertEqual(code, 0, out)
        self.assertEqual(re.findall(r'^\S+', out, re.M), sorted([
            'daily/20260101-000000Z.enc', 'daily/20260102-000000Z.enc', self.object, 'login/20260103-000000Z.enc']))

    def test_never_overwrites(self):
        for make in (lambda: open(self.dest, 'w').close(), lambda: os.symlink('/nonexistent', self.dest)):
            make()
            self.failed('already exists')
            os.remove(self.dest)

    def test_file_that_appears_during_the_download_is_kept(self):
        real = offsite.check_database

        def slow(path):
            real(path)
            with open(self.dest, 'w') as f:
                f.write('mine')
        with mock.patch.object(offsite, 'check_database', slow):
            code, out = self.cli('restore', self.object, self.dest, hidden=[self.key])
        self.assertIn('already exists', out)
        with open(self.dest) as f:
            self.assertEqual(f.read(), 'mine')

    def test_wrong_key(self):
        self.failed('recovery key', hidden=[offsite.new_key()])
        self.failed('recovery key', hidden=['oops'])

    def test_changed_object(self):
        with open(self.stored(self.object), 'r+b') as f:
            f.seek(50)
            f.write(b'zz')
        self.failed('changed')

    def test_download_cut_off(self):
        self.server.cut_downloads = True
        self.failed('cut off')

    def test_missing_or_odd_object(self):
        self.failed('NoSuchKey', 'daily/20200101-000000Z.enc', self.dest)
        self.failed('list', '../../etc/passwd', self.dest)

    def test_no_such_folder(self):
        self.failed('folder', self.object, os.path.join(self.data, 'nope', 'x.sqlite3'))

    def test_disk_full(self):
        soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
        for limit in (100, os.path.getsize(self.stored(self.object)) + 100):    # downloading, decrypting
            resource.setrlimit(resource.RLIMIT_FSIZE, (limit, hard))
            try:
                self.failed('File too large')
            finally:
                resource.setrlimit(resource.RLIMIT_FSIZE, (soft, hard))

    def test_integrity_check_runs(self):
        bad = os.path.join(self.backups, 'bad')
        with open(self.backup(when=1), 'rb') as f:
            data = bytearray(f.read())
        data[4096 + 8:4096 + 200] = b'\xff' * 192    # a well-encrypted copy of a damaged database
        with open(bad, 'wb') as f:
            f.write(data)
        os.utime(bad, (1e9, 1e9))
        self.quiet(offsite.backup_finished, bad, 'daily')
        self.failed('integrity check', offsite.object_name(bad, 'daily'), self.dest)


class SetupTest(OffsiteCase):
    typed = [R2['bucket'], R2['account_id'], R2['access_key_id']]
    secret = R2['secret_access_key']

    def setup_cli(self, *hidden, typed=None):
        return self.cli('setup', typed=typed or self.typed, hidden=hidden or [self.secret])

    def first_run(self, *back):
        """Sets up with a known new key, typing back `back` (that key, if nothing is given)."""
        key = offsite.new_key()
        with mock.patch.object(offsite, 'new_key', lambda: key):
            return (key,) + self.setup_cli(self.secret, *(back or [key.lower().replace('-', ' ')]))

    def test_first_run_then_re_run(self):
        key, code, out = self.first_run()
        self.assertEqual(code, 0, out)
        with open(os.path.join(self.folder, 'recovery-key')) as f:
            self.assertEqual(f.read().strip(), key)
        self.assertEqual(out.count(key), 1)
        self.assertIn('password manager', out)
        self.assertNotIn(self.secret, out)
        self.assertEqual(self.objects(), ['check/setup.enc'])
        self.assertEqual([m for m, _ in self.server.seen], ['PUT', 'GET', 'GET'])
        self.assertEqual(os.stat(self.folder).st_mode & 0o777, 0o700)
        self.assertEqual(sorted(os.listdir(self.folder)), ['recovery-key', 'settings.json'])
        for name in os.listdir(self.folder):
            self.assertEqual(os.stat(os.path.join(self.folder, name)).st_mode & 0o777, 0o600)
        code, out = self.setup_cli()
        self.assertEqual(code, 0, out)
        self.assertNotIn(key, out)
        with open(os.path.join(self.folder, 'recovery-key')) as f:
            self.assertEqual(f.read().strip(), key)

    def test_key_is_kept_only_once_the_owner_proves_they_have_it(self):
        wrong = offsite.new_key()
        for back in ((wrong, '', 'oops'), (wrong, KeyboardInterrupt()), (EOFError(),)):
            key, code, out = self.first_run(*back)
            self.assertNotIn(code, (0, None))
            self.assertNotIn('It works', out)
            self.assertFalse(os.path.exists(os.path.join(self.folder, 'recovery-key')))
            self.assertEqual(self.server.seen, [])
        key = offsite.new_key()                      # a mistake can be corrected
        with mock.patch.object(offsite, 'new_key', lambda: key):
            code, out = self.setup_cli(self.secret, wrong, key)
        self.assertEqual(code, 0, out)

    def test_failed_check_is_not_success_and_keeps_working_settings(self):
        self.configure()
        code, out = self.setup_cli('anotherSecret1234567')
        self.assertNotIn(code, (0, None))
        self.assertIn('SignatureDoesNotMatch', out)
        self.assertNotIn('anotherSecret', out)
        with open(os.path.join(self.folder, 'settings.json')) as f:
            self.assertEqual(json.load(f), R2)

    def test_first_check_fails_nothing_turned_on(self):
        self.server.cut_downloads = True
        _, code, out = self.first_run()
        self.assertNotIn(code, (0, None))
        self.assertFalse(os.path.exists(os.path.join(self.folder, 'settings.json')))
        self.assertTrue(os.path.exists(os.path.join(self.folder, 'recovery-key')))    # the owner has it

    def test_bad_answers_are_not_echoed(self):
        for typed, secret in ((['Bad Bucket'], 'x'), ([R2['bucket'], 'SECRETPASTE'], 'x'),
                              ([R2['bucket'], R2['account_id'], 'SECRET PASTE'], 'x'), (self.typed, 'SECRET PASTE')):
            code, out = self.setup_cli(secret, typed=typed)
            self.assertNotIn(code, (0, None))
            self.assertNotIn('PASTE', out)
        self.assertEqual(self.server.seen, [])

    def test_damaged_key_is_not_replaced(self):
        self.configure()
        with open(os.path.join(self.folder, 'recovery-key'), 'w') as f:
            f.write('half')
        code, out = self.setup_cli()
        self.assertNotIn(code, (0, None))
        with open(os.path.join(self.folder, 'recovery-key')) as f:
            self.assertEqual(f.read(), 'half')


class LargeFileTest(OffsiteCase):
    MB = 300

    def test_large_database_uses_little_memory(self):
        self.configure()
        path = os.path.join(self.backups, 'daybreak-daily-20260101-000000-000000Z.sqlite3')
        db = sqlite3.connect(path)
        db.execute('CREATE TABLE t (b BLOB)')
        for _ in range(self.MB):
            db.execute('INSERT INTO t VALUES (?)', (os.urandom(1 << 20),))
        db.commit()
        db.close()
        child = '''
import http.client, resource, sys
sys.path.insert(0, sys.argv[1])
import offsite
offsite.RESERVE = 0
offsite.OPENSSL = sys.argv[4]
offsite.connect = lambda host: http.client.HTTPConnection('127.0.0.1', int(sys.argv[2]), timeout=60)
before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
offsite.backup_finished(sys.argv[3], 'daily')
offsite.getpass.getpass = lambda p: open(sys.argv[5] + '/offsite/recovery-key').read()
offsite.main(['--data', sys.argv[5], 'restore', offsite.object_name(sys.argv[3], 'daily'), sys.argv[5] + '/back'])
print(before, resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
'''
        r = subprocess.run([sys.executable, '-c', child, os.path.dirname(os.path.abspath(offsite.__file__)),
                            str(self.server.server_port), path, offsite.OPENSSL, self.data], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        before, peak = map(int, r.stdout.split()[-2:])
        unit = 1024 if sys.platform != 'darwin' else 1024 * 1024
        self.assertLess((peak - before) / unit, 60)
        with open(path, 'rb') as a, open(os.path.join(self.data, 'back'), 'rb') as b:
            for chunk in iter(lambda: a.read(1 << 20), b''):
                self.assertEqual(chunk == b.read(1 << 20), True)
            self.assertEqual(b.read(1), b'')


if __name__ == '__main__':
    unittest.main()
