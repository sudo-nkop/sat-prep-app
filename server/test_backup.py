"""Tests for the automatic database backups. Run: python3 -m unittest discover -s server -v"""

import contextlib
import http.client
import io
import json
import os
import re
import resource
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app  # noqa: E402
from test_app import ServerCase  # noqa: E402

APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'app.py')
EMAIL = 'private.person@example.com'
Usage = namedtuple('Usage', 'total used free')
REAL_PAUSE = app.LOGIN_BACKUP_PAUSE
PLENTY = Usage(1 << 50, 0, 1 << 50)


def wait_for(cond, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


def backups(folder, kind):
    """Finished automatic backups of one kind, oldest first."""
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    return sorted(n for n in names if n.startswith('daybreak-%s-' % kind) and n.endswith('.sqlite3'))


def partials(folder):
    return [n for n in os.listdir(folder) if '.partial' in n]


def make_db(path, users=1, blob=0):
    app.Store(path)
    db = sqlite3.connect(path)
    for i in range(users):
        db.execute('INSERT INTO users (id, email, password_hash, created_at) VALUES (?,?,?,0)', (i + 1, '%d%s' % (i, EMAIL), 'x'))
        db.execute('INSERT INTO progress VALUES (?,?,0,0)', (i + 1, 'p' * blob))
    db.commit()
    db.close()


def check(path):
    """(integrity result, number of users) of a backup, opened without changing it."""
    db = sqlite3.connect('file:%s?mode=ro&immutable=1' % path, uri=True)
    try:
        return db.execute('PRAGMA integrity_check').fetchone()[0], db.execute('SELECT count(*) FROM users').fetchone()[0]
    finally:
        db.close()


class BackupCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.db = os.path.join(self.dir, 'daybreak.sqlite3')
        self.folder = os.path.join(self.dir, 'backups')
        p = mock.patch('shutil.disk_usage', return_value=PLENTY)
        self.disk = p.start()
        self.addCleanup(p.stop)

    def daily(self):
        """Run the daily command in this process: (exit code, stdout, stderr)."""
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                app.main(['--db', self.db, 'backup', '--daily'])
                code = 0
            except SystemExit as e:
                code = e.code
                if isinstance(code, str):   # what the interpreter does with sys.exit('text')
                    err.write(code + '\n')
                    code = 1
        return code, out.getvalue(), err.getvalue()

    def assert_one_line(self, err):
        self.assertEqual(err.count('\n'), 1, err)
        self.assertNotIn('example.com', err)
        self.assertNotIn('Traceback', err)


class TestDaily(BackupCase):
    def test_makes_a_complete_private_copy(self):
        make_db(self.db, users=3)
        code, out, err = self.daily()
        self.assertEqual((code, err), (0, ''))
        name, = backups(self.folder, 'daily')
        self.assertRegex(name, r'^daybreak-daily-\d{8}-\d{6}-\d{6}Z\.sqlite3$')
        self.assertIn(name, out)
        path = os.path.join(self.folder, name)
        self.assertEqual(check(path), ('ok', 3))
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(self.folder).st_mode & 0o777, 0o700)
        self.assertEqual([n for n in os.listdir(self.folder) if not n.startswith('.')], [name])

    def test_empty_new_database(self):
        app.Store(self.db)
        self.assertEqual(self.daily()[0], 0)
        self.assertEqual(check(os.path.join(self.folder, backups(self.folder, 'daily')[0])), ('ok', 0))

    def test_missing_or_blank_database_is_an_error_and_is_not_created(self):
        code, _, err = self.daily()
        self.assertEqual(code, 1)
        self.assert_one_line(err)
        self.assertFalse(os.path.exists(self.db))
        open(self.db, 'w').close()
        code, _, err = self.daily()
        self.assertEqual(code, 1)
        self.assert_one_line(err)
        self.assertEqual(backups(self.folder, 'daily'), [])

    def test_prunes_only_its_own_files(self):
        make_db(self.db)
        os.makedirs(self.folder)
        old = ['daybreak-daily-202501%02d-030000-000000Z.sqlite3' % d for d in range(1, 21)]
        keep = ['daybreak-20250101-030000.sqlite3',                       # manual, as in the README
                'daybreak-daily-20250101-030000.sqlite3',
                'daybreak-daily-20250101-030000-000000Z.sqlite3.bak',
                'x-daybreak-daily-20250101-030000-000000Z.sqlite3',
                'daybreak-daily-20250101-030000-000000Z.sqlite3\n',
                'daybreak-login-20250101-030000-000000Z.sqlite3',
                'my-copy.sqlite3.partial']
        for n in old + keep:
            open(os.path.join(self.folder, n), 'w').close()
        outside = os.path.join(self.dir, 'outside')
        open(outside, 'w').close()
        link = 'daybreak-daily-20240101-030000-000000Z.sqlite3'
        os.symlink(outside, os.path.join(self.folder, link))
        folder = 'daybreak-daily-20240102-030000-000000Z.sqlite3'
        os.mkdir(os.path.join(self.folder, folder))
        self.assertEqual(self.daily()[0], 0)
        left = set(os.listdir(self.folder))
        self.assertTrue(set(keep + [link, folder]) <= left)
        self.assertTrue(os.path.exists(outside))
        self.assertEqual(sorted(left & set(old)), old[-13:])              # 13 old + the new one = 14
        self.assertEqual(len(backups(self.folder, 'daily')), 14 + 3)      # + link, folder and the near miss

    def test_new_backup_survives_a_clock_that_went_back(self):
        make_db(self.db)
        os.makedirs(self.folder)
        for d in range(1, 21):
            open(os.path.join(self.folder, 'daybreak-daily-209901%02d-030000-000000Z.sqlite3' % d), 'w').close()
        self.assertEqual(self.daily()[0], 0)
        names = backups(self.folder, 'daily')
        self.assertEqual(len(names), 14)
        self.assertEqual(check(os.path.join(self.folder, names[0])), ('ok', 1))

    def fails_cleanly(self, expect):
        """A failing run: exit 1, one line, earlier backups untouched and not pruned, nothing left behind."""
        before = {}
        os.makedirs(self.folder, exist_ok=True)
        for d in range(1, 21):
            n = 'daybreak-daily-202501%02d-030000-000000Z.sqlite3' % d
            with open(os.path.join(self.folder, n), 'w') as fh:
                fh.write(n)
            before[n] = n
        code, out, err = self.daily()
        self.assertEqual((code, out), (1, ''))
        self.assert_one_line(err)
        self.assertRegex(err, expect)
        self.assertEqual(partials(self.folder), [])
        for n in before:
            with open(os.path.join(self.folder, n)) as fh:
                self.assertEqual(fh.read(), n)
        self.assertEqual(backups(self.folder, 'daily'), sorted(before))

    def test_corrupt_database(self):
        make_db(self.db, users=50, blob=5000)
        size = os.path.getsize(self.db)
        with open(self.db, 'r+b') as fh:
            for at in range(size // 2, size, 4096):
                fh.seek(at)
                fh.write(b'\xff' * 512)
        self.fails_cleanly('integrity check|malformed')

    def test_locked_database(self):
        make_db(self.db)
        db = sqlite3.connect(self.db, isolation_level=None)
        db.execute('PRAGMA journal_mode=DELETE')
        db.execute('BEGIN EXCLUSIVE')
        try:
            with mock.patch.object(app, 'BACKUP_DB_WAIT', 0.2):
                self.fails_cleanly('locked')
        finally:
            db.close()
        self.assertEqual(check(self.db), ('ok', 1))

    def test_low_disk_space_is_skipped_before_writing(self):
        make_db(self.db)
        self.disk.return_value = Usage(1 << 40, 0, app.BACKUP_RESERVE + 1000)
        with mock.patch('os.replace') as replace:
            self.fails_cleanly('disk space')
        replace.assert_not_called()

    def test_disk_filling_up_during_the_copy(self):
        make_db(self.db, users=300, blob=100_000)          # about 30 MB: several steps
        readings = [PLENTY, PLENTY] + [Usage(1 << 40, 0, 1000)] * 50
        self.disk.side_effect = readings
        self.fails_cleanly('disk space')
        self.assertEqual(check(self.db)[0], 'ok')

    def test_disk_full_error_from_sqlite(self):
        make_db(self.db, users=20, blob=100_000)
        limits = resource.getrlimit(resource.RLIMIT_FSIZE)
        resource.setrlimit(resource.RLIMIT_FSIZE, (500_000, limits[1]))        # writing past this fails
        try:
            self.fails_cleanly('full|disk I/O')
        finally:
            resource.setrlimit(resource.RLIMIT_FSIZE, limits)

    def test_data_deleted_before_secure_delete_is_not_copied(self):
        make_db(self.db)
        db = sqlite3.connect(self.db)
        db.execute('PRAGMA secure_delete=OFF')
        for i in range(2, 300):
            db.execute("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, 'x', 0)", (i, 'gone%d@example.com' % i))
            db.execute('INSERT INTO progress VALUES (?, ?, 0, 0)', (i, 'ERASEME' * 1000))
        db.commit()
        db.execute('DELETE FROM users WHERE id > 1')
        db.execute('DELETE FROM progress WHERE user_id > 1')
        db.commit()
        db.close()
        with open(self.db, 'rb') as fh:
            self.assertTrue(b'ERASEME' in fh.read())                   # the live file still has it
        manual = os.path.join(self.dir, 'manual.sqlite3')
        with contextlib.redirect_stdout(io.StringIO()):
            app.main(['--db', self.db, 'backup', manual])
        self.assertEqual(self.daily()[0], 0)
        for path in (manual, os.path.join(self.folder, backups(self.folder, 'daily')[0])):
            with open(path, 'rb') as fh:
                raw = fh.read()
            self.assertFalse(b'ERASEME' in raw or b'gone' in raw, path)
            self.assertEqual(check(path), ('ok', 1))
            with app.Store(path).connect() as db:                      # restored: a deleted id is still never reused
                self.assertEqual(db.execute("INSERT INTO users (email, password_hash, created_at) VALUES ('n', 'x', 0)").lastrowid, 300)

    def test_one_old_backup_that_cannot_be_deleted(self):
        make_db(self.db)
        os.makedirs(self.folder)
        for d in range(1, 21):
            open(os.path.join(self.folder, 'daybreak-daily-202501%02d-030000-000000Z.sqlite3' % d), 'w').close()
        real = os.remove

        def remove(path):
            if '20250101' in path:
                raise PermissionError(1, 'Operation not permitted', path)
            real(path)
        with mock.patch('os.remove', remove):
            code, out, err = self.daily()
        self.assertEqual(code, 0)                                      # the new backup is there, so the run worked
        self.assertIn('Backed up', out)
        self.assert_one_line(err)
        self.assertEqual(len(backups(self.folder, 'daily')), 15)       # the others were still deleted

    def test_leftovers_of_a_killed_run_are_removed(self):
        make_db(self.db)
        os.makedirs(self.folder)
        mine = 'daybreak-login-20250101-030000-000000Z.sqlite3.partial'
        for n in (mine, mine + '-journal', 'daybreak-20250101-030000.sqlite3.partial'):
            open(os.path.join(self.folder, n), 'w').close()
        self.assertEqual(self.daily()[0], 0)
        self.assertEqual(partials(self.folder), ['daybreak-20250101-030000.sqlite3.partial'])

    def test_runs_at_once_and_live_writes(self):
        make_db(self.db, users=200, blob=100_000)
        stop = threading.Event()

        def write():
            db = sqlite3.connect(self.db, timeout=10)
            n = 0
            while not stop.is_set():
                # two rows in one transaction: a copy must have both or neither
                db.execute('INSERT INTO reports (created_at, reason) VALUES (?, ?)', (n, 'a'))
                db.execute('INSERT INTO reports (created_at, reason) VALUES (?, ?)', (n, 'b'))
                db.commit()
                n += 1
            db.close()
        t = threading.Thread(target=write)
        t.start()
        try:
            cmd = [sys.executable, APP, '--db', self.db, 'backup', '--daily']
            runs = [subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(4)]
            results = [(r.communicate(timeout=60), r.returncode) for r in runs]
        finally:
            stop.set()
            t.join()
        self.assertEqual([r[1] for r in results], [0] * 4, results)
        names = backups(self.folder, 'daily')
        self.assertEqual(len(names), 4)
        self.assertEqual(partials(self.folder), [])
        for n in names:
            self.assertEqual(check(os.path.join(self.folder, n)), ('ok', 200))
            db = sqlite3.connect(os.path.join(self.folder, n))
            a, b = [db.execute('SELECT count(*) FROM reports WHERE reason = ?', (r,)).fetchone()[0] for r in 'ab']
            db.close()
            self.assertEqual(a, b)
        self.assertEqual(check(self.db)[0], 'ok')


class TestManual(BackupCase):
    def run_manual(self, dest):
        with contextlib.redirect_stdout(io.StringIO()):
            app.main(['--db', self.db, 'backup', dest])

    def test_failure_keeps_the_file_that_was_there(self):
        dest = os.path.join(self.dir, 'copy.sqlite3')
        with open(dest, 'w') as fh:
            fh.write('earlier')
        with self.assertRaises(SystemExit) as e:
            self.run_manual(dest)
        self.assertNotIn(e.exception.code, (0, None))
        with open(dest) as fh:
            self.assertEqual(fh.read(), 'earlier')

    def test_refuses_to_replace_the_live_database(self):
        make_db(self.db)
        inode = os.stat(self.db).st_ino
        with self.assertRaises(SystemExit):
            self.run_manual(self.db)
        self.assertEqual(os.stat(self.db).st_ino, inode)

    def test_needs_a_destination_or_daily(self):
        for argv in (['backup'], ['backup', 'x', '--daily']):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                app.main(['--db', self.db] + argv)


class LoginBackupCase(ServerCase):
    cfg_overrides = {'login_backups': True, 'rate_login': '1000/1', 'rate_signup': '1000/1'}

    def setUp(self):
        for p in (mock.patch('shutil.disk_usage', return_value=PLENTY),
                  mock.patch.object(app, 'LOGIN_BACKUP_PAUSE', 0.05),
                  mock.patch('sys.stderr', new_callable=io.StringIO)):
            m = p.start()
            self.addCleanup(p.stop)
            if p.attribute == 'disk_usage':
                self.disk = m
        self.err = sys.stderr
        super().setUp()
        self.folder = os.path.join(self.tmp.name, 'backups')

    def login(self, password='correct horse', email=EMAIL):
        return self.request('POST', '/api/login', {'email': email, 'password': password})

    def count(self):
        return len(backups(self.folder, 'login'))

    def failures(self):
        return [line for line in self.err.getvalue().splitlines() if 'backup' in line.lower()]


class TestLoginBackups(LoginBackupCase):
    def test_signup_login_and_logout_each_make_one(self):
        self.signup(EMAIL)
        self.assertTrue(wait_for(lambda: self.count() == 1))
        status, body, _ = self.login()
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: self.count() == 2))
        self.assertEqual(self.request('POST', '/api/logout', token=body['token'])[:2], (200, {'ok': True}))
        self.assertTrue(wait_for(lambda: self.count() == 3))
        self.assertEqual(backups(self.folder, 'daily'), [])
        newest = os.path.join(self.folder, backups(self.folder, 'login')[-1])
        self.assertEqual(check(newest), ('ok', 1))
        db = sqlite3.connect(newest)         # the logout itself is in the copy
        self.assertEqual(db.execute('SELECT count(*) FROM sessions').fetchone()[0], 1)
        db.close()

    def test_failures_and_dead_sessions_make_none(self):
        token = self.signup(EMAIL)
        self.assertTrue(wait_for(lambda: self.count() == 1))
        db = sqlite3.connect(self.server.cfg.db_path)
        db.execute('UPDATE sessions SET expires_at = 1')
        db.commit()
        db.close()
        with mock.patch.object(self.server.login_backups, 'request') as req:
            self.assertEqual(self.login('wrong password')[0], 401)
            self.assertEqual(self.login(email='ghost@example.com')[0], 401)
            self.assertEqual(self.request('POST', '/api/signup', {'birth': '2008-05', 'email': EMAIL, 'password': 'correct horse'})[0], 409)
            for t in (None, 'nonsense', token):            # none, unknown, expired
                self.assertEqual(self.request('POST', '/api/logout', token=t)[:2], (200, {'ok': True}))
            req.assert_not_called()

    def test_burst_makes_one_running_and_one_more(self):
        self.signup(EMAIL)
        self.assertTrue(wait_for(lambda: self.count() == 1))
        started, release, runs, active = threading.Event(), threading.Event(), [], []
        real = app.auto_backup

        def slow(*a, **kw):
            active.append(1)
            runs.append((time.monotonic(), len(active)))
            started.set()
            release.wait(20)
            try:
                return real(*a, **kw)
            finally:
                active.pop()
        with mock.patch.object(app, 'auto_backup', slow):
            self.login()
            self.assertTrue(started.wait(5))
            with ThreadPoolExecutor(20) as pool:
                got = list(pool.map(lambda _: self.login()[0], range(40)))
            last = time.monotonic()
            self.assertEqual(got, [200] * 40)              # answered while the backup was still blocked
            self.assertEqual(len(runs), 1)
            release.set()
            self.assertTrue(wait_for(lambda: self.count() == 3))
            time.sleep(0.5)
        self.assertEqual(len(runs), 2)
        self.assertGreater(runs[1][0], last)
        self.assertEqual({n for _, n in runs}, {1})        # never two at once
        db = sqlite3.connect(os.path.join(self.folder, backups(self.folder, 'login')[-1]))
        self.assertEqual(db.execute('SELECT count(*) FROM sessions').fetchone()[0], 42)
        db.close()

    def test_pause_between_login_backups(self):
        self.assertEqual(REAL_PAUSE, 300)
        with mock.patch.object(app, 'LOGIN_BACKUP_PAUSE', 1.5):
            self.signup(EMAIL)                             # first after a quiet time: at once
            self.assertTrue(wait_for(lambda: self.count() == 1, 1))
            for _ in range(4):
                token = self.login()[1]['token']
                self.request('POST', '/api/logout', token=token)
            self.login()
            time.sleep(0.3)
            self.assertEqual(self.count(), 1)
            self.assertTrue(wait_for(lambda: self.count() == 2, 3))
            time.sleep(2)
            self.assertEqual(self.count(), 2)              # one for all of them
            db = sqlite3.connect(os.path.join(self.folder, backups(self.folder, 'login')[-1]))
            self.assertEqual(db.execute('SELECT count(*) FROM sessions').fetchone()[0], 2)
            db.close()
            t = time.monotonic()
            self.login()                                   # quiet again since then: at once
            self.assertTrue(wait_for(lambda: self.count() == 3, 1))
            self.assertLess(time.monotonic() - t, 1)

    def restart_backups(self):
        """What the next start of the server does."""
        again = app.LoginBackups(self.server.cfg.db_path)
        self.addCleanup(again.stop)

    def test_stop_during_the_pause_leaves_it_for_the_next_start(self):
        with mock.patch.object(app, 'LOGIN_BACKUP_PAUSE', 60):
            self.signup(EMAIL)
            self.assertTrue(wait_for(lambda: self.count() == 1))
            self.login()
            t = time.monotonic()
            self.server.shutdown()
            self.server.server_close()
            self.assertLess(time.monotonic() - t, 2)
            self.assertEqual(self.count(), 1)
            self.restart_backups()
            self.assertTrue(wait_for(lambda: self.count() == 2))
            db = sqlite3.connect(os.path.join(self.folder, backups(self.folder, 'login')[-1]))
            self.assertEqual(db.execute('SELECT count(*) FROM sessions').fetchone()[0], 2)
            db.close()
            time.sleep(0.3)
            self.restart_backups()                         # nothing due: a restart alone makes none
            time.sleep(0.5)
            self.assertEqual(self.count(), 2)

    def test_failing_to_log_a_failure_does_not_stop_later_backups(self):
        full = mock.Mock(side_effect=OSError(28, 'No space left on device'))
        with mock.patch.object(app, 'copy_database', side_effect=app.BackupError('x')), \
                mock.patch.object(app, 'log_line', full):
            self.signup(EMAIL)
            self.assertTrue(wait_for(lambda: full.called))
            time.sleep(0.2)
        self.assertEqual(self.login()[0], 200)
        self.assertTrue(wait_for(lambda: self.count() == 1))

    def test_login_while_the_daily_backup_runs(self):
        self.signup(EMAIL)
        self.assertTrue(wait_for(lambda: self.count() == 1))
        # another process, stopped in the middle of its copy
        code = ('import sys, time; sys.path.insert(0, %r); import app, shutil\n'
                'shutil.disk_usage = lambda p: type("U", (), {"free": 1 << 50})\n'
                'real = app.copy_database\n'
                'def slow(*a, **kw):\n    print("in", flush=True); sys.stdin.readline(); return real(*a, **kw)\n'
                'app.copy_database = slow\n'
                'app.main(["--db", %r, "backup", "--daily"])\n') % (os.path.dirname(APP), self.server.cfg.db_path)
        daily = subprocess.Popen([sys.executable, '-c', code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(daily.stdout.readline(), 'in\n')
            t = time.monotonic()
            self.assertEqual(self.login()[0], 200)
            self.assertLess(time.monotonic() - t, 2)
            time.sleep(0.5)
            self.assertEqual(self.count(), 1)              # waits for the daily one
            daily.communicate('go\n', timeout=20)
        finally:
            daily.kill()
        self.assertEqual(daily.returncode, 0)
        self.assertTrue(wait_for(lambda: self.count() == 2))
        self.assertEqual(len(backups(self.folder, 'daily')), 1)
        self.assertEqual(self.failures(), [])

    def test_unusable_backup_folder(self):
        with open(self.folder, 'w') as fh:
            fh.write('not a folder')
        self.signup(EMAIL)
        self.assertTrue(wait_for(self.failures))
        self.assertEqual(self.login()[0], 200)
        self.assertNotIn(EMAIL, self.err.getvalue())
        os.remove(self.folder)
        self.assertTrue(wait_for(lambda: self.count() == 1))           # recovers by itself

    def test_failed_backup_is_retried_until_it_works(self):
        real, tries = app.auto_backup, []

        def failing(*a):
            tries.append(time.monotonic())
            if len(tries) in (1, 2, 3, 4, 5, 7):
                raise app.BackupError('not enough free disk space')
            return real(*a)
        due = os.path.join(self.folder, '.login-backup-due')
        with mock.patch.object(app, 'auto_backup', failing), mock.patch.object(app, 'LOGIN_BACKUP_PAUSE', 0.2), \
                mock.patch.object(app.offsite, 'backup_finished') as finished:
            self.signup(EMAIL)
            self.assertTrue(wait_for(lambda: len(tries) == 3))
            self.assertTrue(os.path.exists(due))
            self.assertTrue(wait_for(lambda: self.count() == 1))       # with no other login
            time.sleep(0.7)
            self.assertEqual(len(tries), 6)                            # and then it stops
            self.assertFalse(os.path.exists(due))
            self.assertEqual(finished.call_count, 1)                   # offered for upload once
            self.assertTrue(os.path.exists(finished.call_args[0][0]))
            self.assertGreater(min(b - a for a, b in zip(tries, tries[1:])), 0.15)
            self.assertEqual(len(self.failures()), 1)                  # five failures in a row, one line
            self.login()
            self.assertTrue(wait_for(lambda: self.count() == 2))
            self.assertEqual(len(self.failures()), 2)                  # a new failure after a success: a new line

    def test_lasting_failure_is_logged_once_a_day(self):
        self.disk.return_value = Usage(1 << 40, 0, 1000)
        with mock.patch.object(app, 'LOGIN_BACKUP_LOG_EVERY', 0.5):
            self.signup(EMAIL)
            time.sleep(1.8)                                            # about 30 tries
        self.assertIn(len(self.failures()), (3, 4))
        self.assertEqual(app.LOGIN_BACKUP_LOG_EVERY, 86400)

    def test_marker_that_cannot_be_removed_does_not_repeat_the_backup(self):
        real = os.remove

        def remove(path):
            if path.endswith('due'):
                raise PermissionError(1, 'Operation not permitted', path)
            real(path)
        with mock.patch('os.remove', remove):
            self.signup(EMAIL)
            self.assertTrue(wait_for(lambda: self.count() == 1))
            time.sleep(0.5)
            self.assertEqual(self.count(), 1)

    def test_unexpected_error_does_not_stop_later_backups(self):
        with mock.patch.object(app, 'copy_database', side_effect=RuntimeError('about ' + EMAIL)):
            self.signup(EMAIL)
            self.assertTrue(wait_for(self.failures))
        self.assertEqual(len(self.failures()), 1)
        self.assertNotIn(EMAIL, self.err.getvalue())
        self.assertTrue(wait_for(lambda: self.count() == 1))

    def test_low_disk_space(self):
        self.disk.return_value = Usage(1 << 40, 0, 1000)
        self.signup(EMAIL)
        self.assertTrue(wait_for(self.failures))
        self.assertRegex(self.failures()[0], 'disk space')
        self.assertEqual(self.count(), 0)
        self.assertEqual(partials(self.folder), [])

    def test_keeps_20_and_never_touches_the_daily_ones(self):
        os.makedirs(self.folder)
        for kind in ('daily', 'login'):
            for d in range(1, 29):
                open(os.path.join(self.folder, 'daybreak-%s-202501%02d-030000-000000Z.sqlite3' % (kind, d)), 'w').close()
        self.signup(EMAIL)
        self.assertTrue(wait_for(lambda: self.count() == 20))
        self.assertEqual(len(backups(self.folder, 'daily')), 28)
        self.assertEqual(check(os.path.join(self.folder, backups(self.folder, 'login')[-1])), ('ok', 1))

    def test_shutdown_during_a_backup(self):
        make_db(os.path.join(self.tmp.name, 'other.sqlite3'))
        self.signup(EMAIL)
        self.assertTrue(wait_for(lambda: self.count() == 1))
        inside = threading.Event()
        real = app.copy_database

        def slow(db_path, dest, check):
            def slow_check(needed):
                if os.path.exists(dest + '.partial'):
                    inside.set()
                    wait_for(self.server.login_backups.stopping.is_set, 20)
                check(needed)
            return real(db_path, dest, slow_check)
        with mock.patch.object(app, 'copy_database', slow):
            self.login()
            self.assertTrue(inside.wait(5))
            self.assertEqual(len(partials(self.folder)) > 0, True)
            t = time.monotonic()
            self.server.shutdown()
            self.server.server_close()
        self.assertLess(time.monotonic() - t, 5)
        self.assertFalse(self.server.login_backups.thread.is_alive())
        self.assertEqual((self.count(), partials(self.folder)), (1, []))
        self.restart_backups()                             # the one that was cut off is made at the next start
        self.assertTrue(wait_for(lambda: self.count() == 2))
        self.assertEqual(check(self.server.cfg.db_path), ('ok', 1))


class TestLoginBackupsOff(ServerCase):
    def test_off_unless_switched_on(self):
        self.signup(EMAIL)
        self.assertIsNone(self.server.login_backups)
        time.sleep(0.3)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, 'backups')))

    def test_port_already_taken_still_gives_the_real_error(self):
        with self.assertRaises(OSError):
            app.make_server(app.Config(port=self.port, db_path=self.server.cfg.db_path, login_backups=True))

    def test_setting(self):
        for value, on in (('1', True), ('true', True), ('0', False), ('', False)):
            with mock.patch.dict(os.environ, {'LOGIN_BACKUPS': value}):
                self.assertIs(app.Config().login_backups, on)
        with mock.patch.dict(os.environ):
            os.environ.pop('LOGIN_BACKUPS', None)
            self.assertIs(app.Config().login_backups, False)


class TestDeletedAccounts(ServerCase):
    def test_nothing_of_them_is_left_in_the_files_or_a_new_backup(self):
        token = self.signup('deleted.person@example.com')
        for i in range(4):
            self.signup('other%d@example.com' % i)

        def put(size):
            data = {'keys': {'sat-app:x': 'ERASEME-%d-' % size * size}}
            self.assertEqual(self.request('PUT', '/api/progress', {'data': data}, token=token)[0], 200)
        for size in (20, 9000, 300, 30000, 5):             # on one page, on many, and replaced by shorter ones
            put(size)
        self.request('POST', '/api/report', {'reason': 'typo', 'message': 'ERASEME-report'}, token=token)
        status, body, _ = self.request('DELETE', '/api/account', {'password': 'correct horse'}, token=token)
        self.assertEqual(status, 200, body)
        path = self.server.cfg.db_path
        db = sqlite3.connect(path)
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        with mock.patch('shutil.disk_usage', return_value=PLENTY):
            copy = app.auto_backup(path, 'daily')
        for name in (path, path + '-wal', path + '-shm', copy):
            if os.path.exists(name):
                with open(name, 'rb') as fh:
                    raw = fh.read()
                self.assertFalse(b'ERASEME' in raw, name)
                self.assertFalse(b'deleted.person' in raw, name)
        self.assertEqual(db.execute('SELECT count(*) FROM users').fetchone()[0], 4)
        db.close()


class TestSigterm(unittest.TestCase):
    def test_login_backup_still_due_when_killed_is_made_at_the_next_start(self):
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, 'index.html'), 'w').close()
            folder = os.path.join(d, 'backups')
            env = dict(os.environ, LOGIN_BACKUPS='1', PYTHONUNBUFFERED='1')

            def start():
                p = subprocess.Popen([sys.executable, APP, '--port', '0', '--db', os.path.join(d, 'db.sqlite3'), '--static', d],
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env)
                self.addCleanup(p.stdout.close)
                self.addCleanup(p.wait)
                self.addCleanup(p.kill)
                return p, int(re.search(r':(\d+)/', p.stdout.readline()).group(1))
            p, port = start()
            for path, seen in (('/api/signup', 1), ('/api/login', 1)):       # the second falls in the pause
                c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
                c.request('POST', path, json.dumps({'email': EMAIL, 'password': 'correct horse', 'birth': '2008-05'}))
                self.assertLess(c.getresponse().status, 300)
                c.close()
                self.assertTrue(wait_for(lambda: len(backups(folder, 'login')) == seen))
                time.sleep(0.3)
            self.assertEqual(len(backups(folder, 'login')), 1)
            p.kill()
            p.wait()
            start()
            self.assertTrue(wait_for(lambda: len(backups(folder, 'login')) == 2))

    def test_sigterm_stops_the_server_cleanly(self):
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, 'index.html'), 'w').close()
            env = dict(os.environ, LOGIN_BACKUPS='1', PYTHONUNBUFFERED='1')
            p = subprocess.Popen([sys.executable, APP, '--port', '0', '--db', os.path.join(d, 'db.sqlite3'), '--static', d],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
            try:
                self.assertTrue(re.search(r'http://', p.stdout.readline()))
                time.sleep(0.3)
                p.send_signal(signal.SIGTERM)
                _, err = p.communicate(timeout=10)
            finally:
                p.kill()
            self.assertEqual((p.returncode, err), (0, ''))


if __name__ == '__main__':
    unittest.main()
