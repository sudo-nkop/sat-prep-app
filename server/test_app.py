"""Tests for server/app.py. Run: python3 -m unittest discover -s server -v"""

import http.client
import io
import json
import os
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app  # noqa: E402


class ServerCase(unittest.TestCase):
    cfg_overrides = {}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.static = os.path.join(self.tmp.name, 'www')
        os.makedirs(os.path.join(self.static, 'icons'))
        os.makedirs(os.path.join(self.static, 'data'))
        files = {
            'index.html': '<!doctype html><title>Daybreak</title>',
            'manifest.webmanifest': '{"name":"Daybreak"}',
            'manifest.json': '{"name":"Daybreak"}',
            'app.js': 'console.log(1)',
            'styles.css': 'body{}',
            'font.woff2': 'wOF2',
            'icons/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
            'data/questions.json': '{"questions":[]}',
            '.secret': 'nope',
        }
        for name, body in files.items():
            with open(os.path.join(self.static, name), 'w') as fh:
                fh.write(body)
        kw = dict(host='127.0.0.1', port=0, db_path=os.path.join(self.tmp.name, 'db.sqlite3'),
                  static_dir=self.static, allowed_origins='https://example.github.io',
                  admin_token='admin-secret', trust_proxy=False)
        kw.update(self.cfg_overrides)
        self.server = app.make_server(app.Config(**kw))
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def request(self, method, path, body=None, token=None, headers=None, raw=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        h = dict(headers or {})
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            h['Content-Type'] = 'application/json'
        if token:
            h['Authorization'] = 'Bearer ' + token
        conn.request(method, path, body=data, headers=h)
        resp = conn.getresponse()
        payload = resp.read()
        conn.close()
        try:
            parsed = json.loads(payload.decode()) if payload else None
        except ValueError:
            parsed = payload
        return resp.status, parsed, resp

    def signup(self, email='student@example.com', password='correct horse'):
        status, body, _ = self.request('POST', '/api/signup', {'birth': '2008-05', 'email': email, 'password': password})
        self.assertEqual(status, 201, body)
        return body['token']


class TestAccounts(ServerCase):
    def test_health(self):
        status, body, resp = self.request('GET', '/api/health')
        self.assertEqual(status, 200)
        self.assertTrue(body['ok'])
        self.assertEqual(body['name'], "Conti's Review")
        self.assertEqual(resp.getheader('Cache-Control'), 'no-store')

    def test_signup_login_logout(self):
        token = self.signup()
        status, body, _ = self.request('GET', '/api/account', token=token)
        self.assertEqual(status, 200)
        self.assertEqual(body['user']['email'], 'student@example.com')
        self.assertEqual(body['user']['entitlements']['plan'], 'free')

        status, body, _ = self.request('POST', '/api/login', {'email': 'STUDENT@example.com', 'password': 'correct horse'})
        self.assertEqual(status, 200)
        token2 = body['token']
        self.assertNotEqual(token, token2)

        self.assertEqual(self.request('POST', '/api/logout', token=token2)[0], 200)
        self.assertEqual(self.request('GET', '/api/account', token=token2)[0], 401)
        self.assertEqual(self.request('GET', '/api/account', token=token)[0], 200)

    def test_duplicate_and_validation(self):
        self.signup()
        status, body, _ = self.request('POST', '/api/signup', {'birth': '2008-05', 'email': 'student@example.com', 'password': 'another one'})
        self.assertEqual(status, 409)
        self.assertEqual(body['code'], 'email_taken')
        self.assertEqual(self.request('POST', '/api/signup', {'birth': '2008-05', 'email': 'nope', 'password': 'long enough'})[0], 400)
        self.assertEqual(self.request('POST', '/api/signup', {'birth': '2008-05', 'email': 'a@b.co', 'password': 'short'})[0], 400)

    def test_bad_login(self):
        self.signup()
        status, body, _ = self.request('POST', '/api/login', {'email': 'student@example.com', 'password': 'wrong pass'})
        self.assertEqual(status, 401)
        status, body, _ = self.request('POST', '/api/login', {'email': 'ghost@example.com', 'password': 'wrong pass'})
        self.assertEqual(status, 401)

    def test_password_storage(self):
        self.signup()
        db = sqlite3.connect(self.server.cfg.db_path)
        stored, = db.execute('SELECT password_hash FROM users').fetchone()
        tok, = db.execute('SELECT token_hash FROM sessions').fetchone()
        db.close()
        algo, iters, salt, digest = stored.split('$')
        self.assertEqual(algo, 'pbkdf2_sha256')
        self.assertEqual(int(iters), 100_000)
        self.assertEqual(len(__import__('base64').b64decode(salt)), 16)
        self.assertNotIn('correct horse', stored)
        self.assertEqual(len(tok), 64)           # sha256 hex, not the token itself
        self.assertTrue(app.verify_password('correct horse', stored))
        self.assertFalse(app.verify_password('correct horsf', stored))

    def test_expired_token(self):
        token = self.signup()
        db = sqlite3.connect(self.server.cfg.db_path)
        db.execute('UPDATE sessions SET expires_at = ?', (int(time.time()) - 1,))
        db.commit()
        db.close()
        self.assertEqual(self.request('GET', '/api/progress', token=token)[0], 401)

    def test_delete_account(self):
        token = self.signup()
        self.request('PUT', '/api/progress', {'data': {'keys': {'sat-app:history': '[]'}}}, token=token)
        self.assertEqual(self.request('DELETE', '/api/account', {'password': 'wrong one'}, token=token)[0], 403)
        self.assertEqual(self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=token)[0], 200)
        self.assertEqual(self.request('GET', '/api/account', token=token)[0], 401)
        db = sqlite3.connect(self.server.cfg.db_path)
        self.assertEqual(db.execute('SELECT COUNT(*) FROM progress').fetchone()[0], 0)
        db.close()
        # the email is free again
        self.signup()


class TestProgress(ServerCase):
    cfg_overrides = {'max_progress_bytes': 4096}

    def test_roundtrip(self):
        token = self.signup()
        status, body, _ = self.request('GET', '/api/progress', token=token)
        self.assertEqual(body, {'data': None, 'updatedAt': 0})
        blob = {'v': 1, 'keys': {'sat-app:history': '[{"when":"x"}]'}, 'stamps': {'sat-app:history': 5}}
        status, body, _ = self.request('PUT', '/api/progress', {'data': blob, 'baseUpdatedAt': 0}, token=token)
        self.assertEqual(status, 200, body)
        updated = body['updatedAt']
        status, body, _ = self.request('GET', '/api/progress', token=token)
        self.assertEqual(body['data'], blob)
        self.assertEqual(body['updatedAt'], updated)

    def test_requires_auth(self):
        self.assertEqual(self.request('GET', '/api/progress')[0], 401)
        self.assertEqual(self.request('PUT', '/api/progress', {'data': {}})[0], 401)

    def test_stale_base_is_rejected(self):
        token = self.signup()
        _, first, _ = self.request('PUT', '/api/progress', {'data': {'keys': {}}, 'baseUpdatedAt': 0}, token=token)
        status, body, _ = self.request('PUT', '/api/progress', {'data': {'keys': {}}, 'baseUpdatedAt': 0}, token=token)
        self.assertEqual(status, 409)
        self.assertEqual(body['code'], 'stale')
        status, _, _ = self.request('PUT', '/api/progress', {'data': {'keys': {}}, 'baseUpdatedAt': first['updatedAt']}, token=token)
        self.assertEqual(status, 200)

    def test_size_limit(self):
        token = self.signup()
        big = {'data': {'keys': {'sat-app:question-log': 'x' * 5000}}}
        self.assertEqual(self.request('PUT', '/api/progress', big, token=token)[0], 413)

    def test_rejects_foreign_and_excluded_keys(self):
        token = self.signup()
        for k in ('other:key', 'sat-app:auth', 'sat-app:report-queue'):
            status, _, _ = self.request('PUT', '/api/progress', {'data': {'keys': {k: '1'}}}, token=token)
            self.assertEqual(status, 400, k)

    def test_compressed_envelope_is_stored_as_is(self):
        import base64, gzip
        token = self.signup()
        plain = {'v': 1, 'keys': {'sat-app:seen': '["q1"]'}, 'stamps': {}}
        env = {'v': 1, 'encoding': 'gzip+base64', 'rawBytes': 10,
               'gz': base64.b64encode(gzip.compress(json.dumps(plain).encode())).decode()}
        status, body, _ = self.request('PUT', '/api/progress', {'data': env, 'baseUpdatedAt': 0}, token=token)
        self.assertEqual(status, 200, body)
        got = self.request('GET', '/api/progress', token=token)[1]['data']
        self.assertEqual(got, env)
        self.assertEqual(json.loads(gzip.decompress(base64.b64decode(got['gz']))), plain)

    def test_users_are_isolated(self):
        a = self.signup('a@example.com')
        b = self.signup('b@example.com')
        self.request('PUT', '/api/progress', {'data': {'keys': {'sat-app:seen': '["a"]'}}}, token=a)
        self.assertIsNone(self.request('GET', '/api/progress', token=b)[1]['data'])


class TestReports(ServerCase):
    def test_report_and_admin_list(self):
        report = {'questionId': 'm-alge-001', 'skill': 'linear-equations', 'section': 'math', 'reason': 'wrong-answer',
                  'message': 'Key says B, should be C.', 'email': 'kid@example.com', 'clientId': 'abc123', 'appVersion': '2.0.0'}
        status, body, _ = self.request('POST', '/api/report', report)
        self.assertEqual(status, 201, body)
        # retry from an offline queue with the same clientId doesn't duplicate
        status, body2, _ = self.request('POST', '/api/report', report)
        self.assertEqual(status, 200)
        self.assertTrue(body2['duplicate'])
        self.assertEqual(body2['id'], body['id'])

        self.assertEqual(self.request('GET', '/api/admin/reports')[0], 401)
        self.assertEqual(self.request('GET', '/api/admin/reports', token='wrong')[0], 401)
        status, body, _ = self.request('GET', '/api/admin/reports', token='admin-secret')
        self.assertEqual(status, 200)
        self.assertEqual(body['count'], 1)
        r = body['reports'][0]
        self.assertEqual((r['questionId'], r['reason'], r['email']), ('m-alge-001', 'wrong-answer', 'kid@example.com'))

    def test_report_validation(self):
        self.assertEqual(self.request('POST', '/api/report', {'reason': 'spam'})[0], 400)
        self.assertEqual(self.request('POST', '/api/report', {'reason': 'typo', 'email': 'bad'})[0], 400)
        self.assertEqual(self.request('POST', '/api/report', {'reason': 'other'})[0], 400)
        self.assertEqual(self.request('POST', '/api/report', raw=b'not json', headers={'Content-Length': '8'})[0], 400)
        self.assertEqual(self.request('POST', '/api/report', {'reason': 'typo', 'message': 'x' * 20000})[0], 413)

    def test_report_links_account(self):
        token = self.signup('signed@example.com')
        self.request('POST', '/api/report', {'reason': 'typo', 'questionId': 'q1'}, token=token)
        _, body, _ = self.request('GET', '/api/admin/reports', token='admin-secret')
        self.assertEqual(body['reports'][0]['email'], 'signed@example.com')

    def test_cli_reports_and_resolve(self):
        self.request('POST', '/api/report', {'reason': 'typo', 'questionId': 'q-cli', 'message': 'comma'})
        out = io.StringIO()
        with redirect_stdout(out):
            app.main(['--db', self.server.cfg.db_path, 'reports'])
        self.assertIn('q-cli', out.getvalue())
        with redirect_stdout(io.StringIO()):
            app.main(['--db', self.server.cfg.db_path, 'resolve', '1'])
        out = io.StringIO()
        with redirect_stdout(out):
            app.main(['--db', self.server.cfg.db_path, 'reports'])
        self.assertIn('No open reports', out.getvalue())


class TestDeleteAccountReports(ServerCase):
    def report(self, question, token=None, email=None):
        body = {'reason': 'typo', 'questionId': question}
        if email:
            body['email'] = email
        status, out, _ = self.request('POST', '/api/report', body, token=token)
        self.assertEqual(status, 201, out)

    def delete(self, token):
        return self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=token)

    def rows(self, sql):
        db = sqlite3.connect(self.server.cfg.db_path)
        try:
            return db.execute(sql).fetchall()
        finally:
            db.close()

    def questions(self):
        return sorted(r[0] for r in self.rows('SELECT question_id FROM reports'))

    def test_deletes_own_reports_only(self):
        me = self.signup('me@example.com')
        other = self.signup('other@example.com')
        self.report('mine-linked', token=me)
        self.report('mine-linked-other-address', token=me, email='parent@example.com')
        self.report('mine-logged-out', email='  ME@Example.COM ')
        self.report('theirs-linked', token=other)
        self.report('theirs-linked-with-my-address', token=other, email='me@example.com')
        self.report('theirs-logged-out', email='other@example.com')
        self.report('anonymous')
        self.assertEqual(self.delete(me)[0], 200)
        self.assertEqual(self.questions(), ['anonymous', 'theirs-linked', 'theirs-linked-with-my-address', 'theirs-logged-out'])

    def test_failed_deletion_deletes_nothing(self):
        me = self.signup('me@example.com')
        self.request('PUT', '/api/progress', {'data': {'keys': {'sat-app:history': '[]'}}}, token=me)
        self.report('linked', token=me)
        self.report('logged-out', email='me@example.com')
        db = sqlite3.connect(self.server.cfg.db_path)
        db.execute("CREATE TRIGGER fail_delete BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'boom'); END")
        db.commit()
        db.close()
        status, body, _ = self.delete(me)
        self.assertEqual((status, body), (500, {'error': 'Server error.', 'code': 'server_error'}))
        self.assertEqual(self.questions(), ['linked', 'logged-out'])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM reports WHERE user_id IS NOT NULL'), [(1,)])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM progress'), [(1,)])
        self.assertEqual(self.request('GET', '/api/account', token=me)[0], 200)

    def test_report_arriving_during_deletion_is_not_linked(self):
        me = self.signup('me@example.com')
        original = app.Handler.current_user
        deleted = []

        def delete_after_lookup(handler, db, required=True):
            user = original(handler, db, required)
            if handler.command == 'POST':   # the report has its user; the account goes before the insert
                deleted.append(self.delete(me)[0])
                # the next signup must not inherit the report
                self.signup('next@example.com')
            return user

        with mock.patch.object(app.Handler, 'current_user', delete_after_lookup):
            self.report('late', token=me)
        self.assertEqual(deleted, [200])
        self.assertEqual(self.rows('SELECT question_id, user_id FROM reports'), [('late', None)])


# The schema before user ids stopped being reused.
OLD_SCHEMA = app.SCHEMA.replace(' AUTOINCREMENT', '')


class TestRequestsOutlivingTheirAccount(ServerCase):
    """A request authorised before a deletion must not touch whoever signs up next."""

    def setUp(self):
        super().setUp()
        self.token = self.signup('gone@example.com')
        self.after_replace = None

    def rows(self):
        db = sqlite3.connect(self.server.cfg.db_path)
        try:
            return {q: db.execute(q).fetchall() for q in (
                'SELECT * FROM users ORDER BY id', 'SELECT token_hash, user_id FROM sessions ORDER BY token_hash',
                'SELECT * FROM progress ORDER BY user_id', 'SELECT * FROM reports ORDER BY id')}
        finally:
            db.close()

    def replace_account(self):
        """Delete the account and sign someone else up, once."""
        if self.after_replace is not None:
            return
        self.after_replace = {}
        self.assertEqual(self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=self.token)[0], 200)
        self.signup('next@example.com', 'their own password')
        self.after_replace = self.rows()

    def after_lookup(self, method):
        original = app.Handler.current_user

        def hook(handler, db, required=True):
            user = original(handler, db, required)
            if handler.command == method and handler._body_read:     # the lookup just before the write
                self.replace_account()
            return user
        return mock.patch.object(app.Handler, 'current_user', hook)

    def assert_new_account_untouched(self):
        self.assertTrue(self.after_replace, 'the account was never replaced')
        self.assertEqual(self.rows(), self.after_replace)

    def test_progress_upload(self):
        with self.after_lookup('PUT'):
            status = self.request('PUT', '/api/progress', {'data': {'keys': {'sat-app:seen': '["mine"]'}}}, token=self.token)[0]
        self.assert_new_account_untouched()
        self.assertNotEqual(status, 200)

    def test_second_deletion(self):
        with self.after_lookup('DELETE'):
            self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=self.token)
        self.assert_new_account_untouched()

    def test_login_gets_no_session_and_writes_no_last_login(self):
        original = app.verify_password

        def hook(password, stored):
            ok = original(password, stored)
            self.replace_account()
            return ok
        with mock.patch.object(app, 'verify_password', hook):
            status, body, _ = self.request('POST', '/api/login', {'email': 'gone@example.com', 'password': 'correct horse'})
        self.assert_new_account_untouched()
        self.assertNotIn('token', body, status)

    def test_password_reset_typed_during_the_deletion(self):
        def typed():
            self.replace_account()
            return 'a brand new password\n'
        with mock.patch.object(sys, 'stdin', mock.Mock(readline=typed)), redirect_stdout(io.StringIO()):
            app.main(['--db', self.server.cfg.db_path, 'reset-password', 'gone@example.com', '--password-stdin'])
        self.assert_new_account_untouched()


class TestUserIdsAreNeverReused(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'db.sqlite3')

    def tearDown(self):
        self.tmp.cleanup()

    def add(self, db, email):
        return db.execute('INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)',
                          (email, app.hash_password('correct horse'), 1)).lastrowid

    def test_after_deletion_and_import_replace(self):
        with app.Store(self.path).connect() as db:
            first = self.add(db, 'a@example.com')
            dump = app.export_data(db)
            db.execute('DELETE FROM users')
            second = self.add(db, 'a@example.com')
            app.import_data(db, dump, replace=True)
            third, = db.execute('SELECT id FROM users').fetchone()
        self.assertTrue(first < second < third, (first, second, third))

    def test_existing_database_is_upgraded_in_place(self):
        db = sqlite3.connect(self.path)
        db.executescript(OLD_SCHEMA)
        uid = self.add(db, 'kept@example.com')
        db.execute("UPDATE users SET last_login_at = 2, entitlements = '{\"plan\":\"pass\"}'")
        db.execute("INSERT INTO sessions VALUES ('t', ?, 1, 2, 1)", (uid,))
        db.execute("INSERT INTO progress VALUES (?, '{}', 3, 2)", (uid,))
        db.execute("INSERT INTO reports (created_at, reason, user_id) VALUES (1, 'typo', ?)", (uid,))
        db.commit()
        tables = ('users', 'sessions', 'progress', 'reports')
        before = [db.execute('SELECT * FROM ' + t).fetchall() for t in tables]
        db.close()

        app.Store(self.path)
        with app.Store(self.path).connect() as db:     # opening again changes nothing
            self.assertEqual([[tuple(r) for r in db.execute('SELECT * FROM ' + t)] for t in tables], before)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            with self.assertRaises(sqlite3.IntegrityError):
                self.add(db, 'KEPT@example.com')
            db.execute('DELETE FROM users WHERE id = ?', (uid,))     # the cascades still point at users
            self.assertEqual(db.execute('SELECT COUNT(*) FROM sessions').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM progress').fetchone()[0], 0)
            self.assertGreater(self.add(db, 'next@example.com'), uid)


class TestEntitlements(ServerCase):
    def cli(self, *args):
        out = io.StringIO()
        with redirect_stdout(out):
            app.main(['--db', self.server.cfg.db_path, *args])
        return out.getvalue()

    def entitlements(self, token):
        status, body, _ = self.request('GET', '/api/account', token=token)
        self.assertEqual(status, 200)
        return body['user']['entitlements']

    def test_default_shape(self):
        token = self.signup()
        self.assertEqual(self.entitlements(token), {'plan': 'free', 'earlyAccess': True, 'pass': None})

    def test_grant_and_revoke_pass(self):
        token = self.signup()
        out = self.cli('grant-pass', 'Student@Example.com', '2027-03-06', '--order', 'ord_123')
        self.assertIn('2027-03-06', out)
        self.assertEqual(self.entitlements(token), {
            'plan': 'pass', 'earlyAccess': True,
            'pass': {'until': '2027-03-06', 'kind': 'test-date', 'orderId': 'ord_123'}})
        # login returns it too, so a new device restores the pass
        status, body, _ = self.request('POST', '/api/login', {'email': 'student@example.com', 'password': 'correct horse'})
        self.assertEqual(body['user']['entitlements']['pass']['until'], '2027-03-06')
        self.cli('grant-pass', 'student@example.com', '2027-05-01')
        self.assertEqual(self.entitlements(token)['pass']['orderId'], 'manual-2027-05-01')
        self.assertIn('free plan', self.cli('revoke-pass', 'student@example.com'))
        self.assertEqual(self.entitlements(token), {'plan': 'free', 'earlyAccess': True, 'pass': None})

    def test_early_access_toggle_keeps_pass(self):
        token = self.signup()
        self.cli('grant-pass', 'student@example.com', '2027-03-06')
        self.cli('early-access', 'student@example.com', 'off')
        ent = self.entitlements(token)
        self.assertFalse(ent['earlyAccess'])
        self.assertEqual(ent['pass']['until'], '2027-03-06')
        self.cli('early-access', 'student@example.com', 'on')
        self.assertTrue(self.entitlements(token)['earlyAccess'])

    def test_grant_pass_rejects_bad_input(self):
        self.signup()
        for bad in ('2027-3-6', '2027-02-30', 'soon', ''):
            with self.assertRaises(SystemExit):
                self.cli('grant-pass', 'student@example.com', bad)
        with self.assertRaises(SystemExit):
            self.cli('grant-pass', 'nobody@example.com', '2027-03-06')

    def test_bad_stored_entitlements_fall_back_to_defaults(self):
        token = self.signup()
        db = sqlite3.connect(self.server.cfg.db_path)
        db.execute("UPDATE users SET entitlements = '[1, 2]'")
        db.commit()
        db.close()
        self.assertEqual(self.entitlements(token), app.DEFAULT_ENTITLEMENTS)

    def test_helpers(self):
        ent = app.with_pass(dict(app.DEFAULT_ENTITLEMENTS), '2027-03-06', 'o1')
        self.assertEqual(ent['pass'], {'until': '2027-03-06', 'kind': 'test-date', 'orderId': 'o1'})
        self.assertEqual(ent['plan'], 'pass')
        self.assertEqual(app.without_pass(ent), {'plan': 'free', 'earlyAccess': True, 'pass': None})
        self.assertEqual(app.entitlements_of('not json'), app.DEFAULT_ENTITLEMENTS)


class TestExportImport(ServerCase):
    def test_roundtrip_to_new_db(self):
        token = self.signup('move@example.com')
        self.request('PUT', '/api/progress', {'data': {'keys': {'sat-app:seen': '["q1"]'}}}, token=token)
        self.request('POST', '/api/report', {'reason': 'typo', 'questionId': 'q1', 'clientId': 'c1'})
        dump_path = os.path.join(self.tmp.name, 'dump.json')
        new_db = os.path.join(self.tmp.name, 'new.sqlite3')
        with redirect_stdout(io.StringIO()):
            app.main(['--db', self.server.cfg.db_path, 'export', dump_path])
            app.main(['--db', new_db, 'import', dump_path])
            app.main(['--db', new_db, 'import', dump_path])     # idempotent: nothing duplicated
        with open(dump_path) as fh:
            dump = json.load(fh)
        self.assertEqual(dump['format'], 'daybreak-export')
        self.assertEqual(dump['users'][0]['email'], 'move@example.com')
        self.assertEqual(oct(os.stat(dump_path).st_mode & 0o777), '0o600')
        db = sqlite3.connect(new_db)
        self.assertEqual(db.execute('SELECT COUNT(*) FROM users').fetchone()[0], 1)
        self.assertEqual(db.execute('SELECT COUNT(*) FROM reports').fetchone()[0], 1)
        stored, = db.execute('SELECT password_hash FROM users').fetchone()
        data, = db.execute('SELECT data FROM progress').fetchone()
        db.close()
        self.assertTrue(app.verify_password('correct horse', stored))
        self.assertEqual(json.loads(data)['keys']['sat-app:seen'], '["q1"]')

class TestAgeCheck(ServerCase):
    cfg_overrides = {'rate_signup': '100/60'}

    def signup_born(self, birth, email='kid@example.com'):
        status, body, _ = self.request('POST', '/api/signup', {'email': email, 'password': 'correct horse', 'birth': birth})
        return status, body.get('code')

    def test_age_is_required_and_checked(self):
        now = time.gmtime()
        def ago(months):
            m = now.tm_year * 12 + now.tm_mon - 1 - months
            return '%04d-%02d' % (m // 12, m % 12 + 1)
        for bad in (None, '', '2008', '2008-13', '2008-5', '2008-05-01', 200805, ago(-1), '1800-01'):
            self.assertEqual(self.signup_born(bad), (400, 'bad_birth'), bad)
        for young in (ago(0), ago(12 * 12), ago(13 * 12)):       # the birthday month itself: the day isn't known
            self.assertEqual(self.signup_born(young), (403, 'too_young'), young)
        self.assertEqual(self.signup_born(ago(13 * 12 + 1)), (201, None))

    def test_birth_date_is_not_stored(self):
        self.signup_born('2008-05')
        db = sqlite3.connect(self.server.cfg.db_path)
        self.assertNotIn('2008-05', '\n'.join(db.iterdump()))
        db.close()


class TestPasswordResetOff(ServerCase):
    def test_says_so(self):
        self.signup()
        status, body, _ = self.request('POST', '/api/password/forgot', {'email': 'student@example.com'})
        self.assertEqual((status, body['code']), (503, 'mail_off'))


class TestPasswordReset(ServerCase):
    def setUp(self):
        self.mails = mails = []
        self.mail_status = 200
        case = self

        class FakeResend(app.http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                mails.append((dict(self.headers), body))
                self.send_response(case.mail_status)
                self.send_header('Content-Length', '0')
                self.end_headers()

            def log_message(self, *a):
                pass

        self.resend = app.http.server.HTTPServer(('127.0.0.1', 0), FakeResend)
        threading.Thread(target=self.resend.serve_forever, daemon=True).start()
        self.cfg_overrides = {'mail_key': 're_test', 'mail_from': "Conti's Review <no-reply@example.com>", 'app_url': 'https://app.example.com/',
                              'mail_api_url': 'http://127.0.0.1:%d/emails' % self.resend.server_address[1],
                              'rate_login': '20/300', 'rate_forgot': '5/3600'}
        super().setUp()

    def tearDown(self):
        super().tearDown()
        self.resend.shutdown()
        self.resend.server_close()

    def forgot(self, email='student@example.com', **kw):
        status, body, _ = self.request('POST', '/api/password/forgot', {'email': email}, **kw)
        self.server.mailer.jobs.join()
        return status, body

    def link_token(self):
        text = self.mails[-1][1]['text']
        return text.split('https://app.example.com/index.html#reset=')[1].split()[0]

    def reset(self, token, password='a new password'):
        status, body, _ = self.request('POST', '/api/password/reset', {'token': token, 'password': password})
        return status, body

    def db(self, sql, *args):
        db = sqlite3.connect(self.server.cfg.db_path)
        try:
            rows = db.execute(sql, args).fetchall()
            db.commit()
            return rows
        finally:
            db.close()

    def login(self, password):
        return self.request('POST', '/api/login', {'email': 'student@example.com', 'password': password})[0]

    def test_whole_flow(self):
        old_login = self.signup()
        self.assertEqual(self.forgot(' Student@Example.com', headers={'Host': 'evil.example'}), (200, {'ok': True}))
        headers, mail = self.mails[0]
        self.assertEqual((mail['to'], mail['from']), (['student@example.com'], "Conti's Review <no-reply@example.com>"))
        self.assertEqual(headers['Authorization'], 'Bearer re_test')
        self.assertTrue(headers['User-Agent'].startswith(app.APP_NAME + '/'))
        self.assertNotIn('evil', json.dumps(mail))
        first = self.link_token()
        self.assertIn(first, mail['html'])
        self.assertEqual(self.db('SELECT token_hash FROM password_resets'), [(app.token_digest(first),)])   # never the token
        self.forgot()
        second = self.link_token()
        status, body = self.reset(first, 'short')
        self.assertEqual((status, body['code']), (400, 'weak_password'))        # and the link still works
        self.assertEqual(self.reset(first), (200, {'ok': True, 'email': 'student@example.com'}))
        self.assertEqual((self.login('correct horse'), self.login('a new password')), (401, 200))
        self.assertEqual(self.request('GET', '/api/account', token=old_login)[0], 401)
        for used in (first, second):        # one use ends every link
            status, body = self.reset(used)
            self.assertEqual((status, body['code']), (400, 'bad_token'))

    def test_unknown_address_gets_the_same_answer_and_no_email(self):
        self.signup()
        self.assertEqual(self.forgot('ghost@example.com'), self.forgot())
        self.assertEqual(len(self.mails), 1)
        self.assertEqual(self.forgot('nope')[0], 400)

    def test_expired_and_invented_links(self):
        self.signup()
        self.forgot()
        self.db('UPDATE password_resets SET expires_at = ?', int(time.time()) - 1)
        for token in (self.link_token(), 'invented', '', None):
            status, body = self.reset(token)
            self.assertEqual((status, body['code']), (400, 'bad_token'))
        self.assertEqual(self.login('correct horse'), 200)

    def test_link_dies_with_the_account_and_with_an_admin_reset(self):
        login = self.signup()
        self.forgot()
        self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=login)
        self.signup()       # the same address again
        self.assertEqual(self.reset(self.link_token())[0], 400)
        self.forgot()
        with mock.patch.object(sys, 'stdin', io.StringIO('set by the admin\n')), redirect_stdout(io.StringIO()):
            app.main(['--db', self.server.cfg.db_path, 'reset-password', 'student@example.com', '--password-stdin'])
        self.assertEqual(self.reset(self.link_token())[0], 400)
        self.assertEqual(self.login('set by the admin'), 200)

    def test_two_requests_with_one_link(self):
        self.signup()
        self.forgot()
        token, results = self.link_token(), []
        threads = [threading.Thread(target=lambda i=i: results.append(self.reset(token, 'password number %d' % i)[0])) for i in range(4)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(sorted(results), [200, 400, 400, 400])

    def test_limited_per_address(self):
        for _ in range(5):
            self.assertEqual(self.forgot('ghost@example.com')[0], 200)
        self.assertEqual(self.forgot('ghost@example.com')[0], 429)

    def test_a_failed_email_is_logged_without_the_address(self):
        self.signup()
        self.mail_status = 500
        log = io.StringIO()
        with mock.patch.object(app, 'log', log.write):
            self.assertEqual(self.forgot()[0], 200)
            self.mail_status = 200
            self.forgot()
        self.assertIn('Password reset email failed: HTTP 500', log.getvalue())
        self.assertNotIn('student@', log.getvalue())
        self.assertEqual(self.reset(self.link_token())[0], 200)     # the mailer carried on


class TestAdminOff(ServerCase):
    cfg_overrides = {'admin_token': ''}

    def test_admin_disabled_without_token(self):
        self.assertEqual(self.request('GET', '/api/admin/reports', token='')[0], 404)


class TestRateLimits(ServerCase):
    cfg_overrides = {'rate_login': (3, 60), 'rate_signup': (2, 60), 'rate_report': (2, 60)}

    def test_login_limit(self):
        for _ in range(3):
            self.assertEqual(self.request('POST', '/api/login', {'email': 'x@example.com', 'password': 'wrong pass'})[0], 401)
        status, body, resp = self.request('POST', '/api/login', {'email': 'x@example.com', 'password': 'wrong pass'})
        self.assertEqual(status, 429)
        self.assertTrue(int(resp.getheader('Retry-After')) > 0)

    def test_signup_limit(self):
        self.signup('one@example.com')
        self.signup('two@example.com')
        self.assertEqual(self.request('POST', '/api/signup', {'birth': '2008-05', 'email': 'three@example.com', 'password': 'long enough'})[0], 429)

    def test_report_limit(self):
        for i in range(2):
            self.assertEqual(self.request('POST', '/api/report', {'reason': 'typo', 'questionId': str(i)})[0], 201)
        self.assertEqual(self.request('POST', '/api/report', {'reason': 'typo', 'questionId': 'z'})[0], 429)

    def test_limiter_window(self):
        rl = app.RateLimiter()
        self.assertEqual(rl.hit('login', 'k', (1, 1)), 0)
        self.assertGreater(rl.hit('login', 'k', (1, 1)), 0)


# (address as received, rate-limit key); workers/test/api.test.js holds rateKey() to the same table
RATE_KEYS = [
    ('203.0.113.7', '203.0.113.7'),
    ('::ffff:1.2.3.4', '1.2.3.4'),
    ('::FFFF:0102:0304', '1.2.3.4'),
    ('0:0:0:0:0:ffff:1.2.3.4%en0', '1.2.3.4'),
    ('2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::/64'),
    ('2001:0DB8:0001:0002:0000:0000:0000:0001', '2001:db8:1:2::/64'),
    ('2001:db8:1:2::', '2001:db8:1:2::/64'),
    ('2001:db8::1', '2001:db8::/64'),
    ('fe80::1%en0', 'fe80::/64'),
    ('::1', '::/64'),
    ('', 'unknown'),
    ('unknown', 'unknown'),
    ('999.1.1.1', 'unknown'),
    ('01.2.3.4', 'unknown'),
    ('1.2.3', 'unknown'),
    ('1.2.3.4:80', 'unknown'),
    ('[2001:db8::1]', 'unknown'),
    ('2001:db8::1]/x', 'unknown'),
    ('2001:db8::1::2', 'unknown'),
    ('2001:db8::12345', 'unknown'),
    ('1.2.3.4, 5.6.7.8', 'unknown'),
    ('%en0', 'unknown'),
]


class TestRateKey(unittest.TestCase):
    def test_table(self):
        for given, key in RATE_KEYS:
            self.assertEqual(app.rate_key(given), key, given)


class TestRateLimitsByNetwork(ServerCase):
    cfg_overrides = {'trust_proxy': True, 'rate_login': (2, 60), 'rate_signup': (2, 60), 'rate_report': (2, 60)}

    def statuses(self, addresses, path='/api/report', token=None, header='CF-Connecting-IP'):
        out = []
        for i, address in enumerate(addresses):
            body = {'email': 's%d-%s@example.com' % (i, path[5:]), 'password': 'long enough', 'birth': '2008-05',
                    'reason': 'typo', 'questionId': str(i)}
            method = 'GET' if path.startswith('/api/admin') else 'POST'
            out.append(self.request(method, path, None if method == 'GET' else body, token=token,
                                    headers={header: address})[0])
        return out

    ROTATING = ['2001:db8:1:2::1', '2001:DB8:1:2:ffff::2', '2001:0db8:0001:0002:0:0:0:3']

    def test_each_limit_counts_an_ipv6_64(self):
        self.assertEqual(self.statuses(self.ROTATING, '/api/signup'), [201, 201, 429])
        self.assertEqual(self.statuses(self.ROTATING, '/api/login'), [401, 401, 429])
        self.assertEqual(self.statuses(self.ROTATING, '/api/report'), [201, 201, 429])
        many = ['2001:db8:1:2::%x' % i for i in range(21)]
        self.assertEqual(self.statuses(many, '/api/admin/reports', token='wrong'), [401] * 20 + [429])

    def test_other_networks_and_ipv4_stay_separate(self):
        self.assertEqual(self.statuses(['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:3::1']), [201] * 3)
        self.assertEqual(self.statuses(['203.0.113.1', '203.0.113.1', '203.0.113.2', '203.0.113.1']),
                         [201, 201, 201, 429])

    def test_mapped_ipv4_is_that_ipv4(self):
        self.assertEqual(self.statuses(['198.51.100.9', '::ffff:198.51.100.9', '::FFFF:c633:6409']), [201, 201, 429])

    def test_unreadable_addresses_share_one_limit(self):
        self.assertEqual(self.statuses(['junk-1', 'junk-2', 'junk-3']), [201, 201, 429])

    def test_forwarded_for_is_grouped_too(self):
        hops = ['9.9.9.%d, %s' % (i, a) for i, a in enumerate(self.ROTATING)]
        self.assertEqual(self.statuses(hops, header='X-Forwarded-For'), [201, 201, 429])

    def test_cf_header_wins_over_forwarded_for(self):
        # Cloudflare sets CF-Connecting-IP; a visitor's own X-Forwarded-For must not count.
        out = [self.request('POST', '/api/report', {'reason': 'typo', 'questionId': str(i)}, headers={
            'CF-Connecting-IP': '203.0.113.5', 'X-Forwarded-For': '10.0.0.%d' % i})[0] for i in range(3)]
        self.assertEqual(out, [201, 201, 429])


class TestStaticAndHeaders(ServerCase):
    def test_static_files_and_mime_types(self):
        cases = {
            '/': 'text/html', '/index.html': 'text/html', '/app.js': 'text/javascript', '/styles.css': 'text/css',
            '/manifest.webmanifest': 'application/manifest+json', '/manifest.json': 'application/json',
            '/font.woff2': 'font/woff2', '/icons/icon.svg': 'image/svg+xml', '/data/questions.json': 'application/json',
        }
        for path, ctype in cases.items():
            status, _, resp = self.request('GET', path)
            self.assertEqual(status, 200, path)
            self.assertTrue(resp.getheader('Content-Type').startswith(ctype), (path, resp.getheader('Content-Type')))

    def test_gzip_large_text(self):
        import gzip
        big = '{"questions":[' + ','.join('{"id":"q%d","prompt":"Which choice completes the text?"}' % i for i in range(400)) + ']}'
        with open(os.path.join(self.static, 'data', 'questions.json'), 'w') as fh:
            fh.write(big)
        status, raw, resp = self.request('GET', '/data/questions.json', headers={'Accept-Encoding': 'gzip, br'})
        self.assertEqual(status, 200)
        self.assertEqual(resp.getheader('Content-Encoding'), 'gzip')
        self.assertEqual(resp.getheader('Vary'), 'Accept-Encoding')
        self.assertTrue(resp.getheader('Content-Type').startswith('application/json'))
        self.assertEqual(resp.getheader('Cache-Control'), 'no-cache')
        body = raw if isinstance(raw, bytes) else None
        if body is None:  # request() may decode JSON; fetch raw bytes directly
            conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
            conn.request('GET', '/data/questions.json', headers={'Accept-Encoding': 'gzip'})
            r = conn.getresponse(); body = r.read(); conn.close()
        self.assertLess(len(body), len(big) // 3)
        self.assertEqual(gzip.decompress(body).decode(), big)
        # revalidation still gives 304 with the gzipped variant
        lm = resp.getheader('Last-Modified')
        status, _, resp = self.request('GET', '/data/questions.json', headers={'Accept-Encoding': 'gzip', 'If-Modified-Since': lm})
        self.assertEqual(status, 304)
        # no Accept-Encoding: plain bytes
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.putrequest('GET', '/data/questions.json', skip_accept_encoding=True); conn.endheaders()
        r = conn.getresponse(); plain = r.read(); conn.close()
        self.assertIsNone(r.getheader('Content-Encoding'))
        self.assertEqual(plain.decode(), big)

    def test_blocked_paths(self):
        for path in ('/.secret', '/data/', '/../app.py', '/%2e%2e/app.py', '/nope.html'):
            conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
            conn.putrequest('GET', path, skip_accept_encoding=True)
            conn.endheaders()
            resp = conn.getresponse()
            resp.read()
            conn.close()
            self.assertEqual(resp.status, 404, path)

    def test_security_headers(self):
        _, _, resp = self.request('GET', '/')
        self.assertEqual(resp.getheader('X-Content-Type-Options'), 'nosniff')
        self.assertIn("frame-ancestors 'none'", resp.getheader('Content-Security-Policy'))
        self.assertEqual(resp.getheader('Cache-Control'), 'no-cache')
        self.assertNotIn('Python', resp.getheader('Server'))

    def test_cors(self):
        _, _, resp = self.request('GET', '/api/health', headers={'Origin': 'https://example.github.io'})
        self.assertEqual(resp.getheader('Access-Control-Allow-Origin'), 'https://example.github.io')
        _, _, resp = self.request('GET', '/api/health', headers={'Origin': 'https://evil.example'})
        self.assertIsNone(resp.getheader('Access-Control-Allow-Origin'))
        status, _, resp = self.request('OPTIONS', '/api/progress', headers={
            'Origin': 'https://example.github.io', 'Access-Control-Request-Method': 'PUT'})
        self.assertEqual(status, 204)
        self.assertIn('PUT', resp.getheader('Access-Control-Allow-Methods'))
        self.assertIn('Authorization', resp.getheader('Access-Control-Allow-Headers'))

    def test_unknown_api_and_methods(self):
        self.assertEqual(self.request('GET', '/api/nope')[0], 404)
        self.assertEqual(self.request('GET', '/api/login')[0], 405)
        self.assertEqual(self.request('POST', '/index.html', {})[0], 405)

    def test_keepalive_after_rejected_body(self):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.request('POST', '/api/report', body=json.dumps({'reason': 'spam'}), headers={'Content-Type': 'application/json'})
        r = conn.getresponse(); r.read()
        self.assertEqual(r.status, 400)
        conn.request('GET', '/api/health')
        r = conn.getresponse()
        self.assertEqual(json.loads(r.read())['ok'], True)
        conn.close()


class TestConfig(unittest.TestCase):
    def test_parse_rate(self):
        self.assertEqual(app.parse_rate('5/60', (1, 1)), (5, 60))
        self.assertEqual(app.parse_rate('junk', (1, 1)), (1, 1))

    def test_env_file(self):
        with tempfile.NamedTemporaryFile('w', suffix='.env', delete=False) as fh:
            fh.write('# comment\nDAYBREAK_TEST_X="hello"\n')
        try:
            os.environ.pop('DAYBREAK_TEST_X', None)
            app.load_env_file(fh.name)
            self.assertEqual(os.environ['DAYBREAK_TEST_X'], 'hello')
        finally:
            os.unlink(fh.name)
            os.environ.pop('DAYBREAK_TEST_X', None)

    def test_progress_cap_matches_workers(self):
        os.environ.pop('MAX_PROGRESS_BYTES', None)
        self.assertEqual(app.Config().max_progress, 1_900_000)

    def test_iterations_fixed_for_portability(self):
        self.assertEqual(app.Config(iterations=1000).iterations, 100_000)

    def test_known_hash_vector(self):
        # Shared with the Workers backend: same salt + password must give this string.
        h = app.hash_password('correct horse', 100_000, salt=bytes(range(16)))
        self.assertEqual(h.split('$')[:3], ['pbkdf2_sha256', '100000', 'AAECAwQFBgcICQoLDA0ODw=='])
        self.assertTrue(app.verify_password('correct horse', h))
        # hashes with other iteration counts still verify
        self.assertTrue(app.verify_password('x' * 8, app.hash_password('x' * 8, 200_000)))

    def test_backup(self):
        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, 'a.sqlite3')
            app.Store(src)
            with redirect_stdout(io.StringIO()):
                app.main(['--db', src, 'backup', os.path.join(d, 'b', 'copy.sqlite3')])
            db = sqlite3.connect(os.path.join(d, 'b', 'copy.sqlite3'))
            self.assertIn('users', [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")])
            db.close()


if __name__ == '__main__':
    unittest.main()
