#!/usr/bin/env python3
"""Daybreak server: serves www/ and a small JSON API for accounts, progress
sync and question error reports.

Standard library only (runs on the /usr/bin/python3 that ships with the macOS
Xcode command-line tools, Python 3.9+). One SQLite file holds everything.

    python3 server/app.py                      # serve on 127.0.0.1:8765
    python3 server/app.py --port 8800 --host 0.0.0.0
    python3 server/app.py reports [--all] [--json]
    python3 server/app.py resolve <report-id>
    python3 server/app.py reset-password <email>
    python3 server/app.py backup <dest.sqlite3>   /   backup --daily
    python3 server/app.py export <file.json>   /   import <file.json> [--replace]

Configuration comes from flags or environment variables (flags win):

    HOST, PORT, DB_PATH, STATIC_DIR, ALLOWED_ORIGINS, ADMIN_TOKEN,
    TRUST_PROXY, TOKEN_TTL_DAYS, MAX_PROGRESS_BYTES,
    RATE_LIMIT_LOGIN, RATE_LIMIT_SIGNUP, RATE_LIMIT_REPORT, RATE_LIMIT_FORGOT,
    RESEND_API_KEY, MAIL_FROM, APP_URL, LOGIN_BACKUPS, LOG_FILE, DAYBREAK_ENV_FILE

See server/README.md for what each one does.
"""

import argparse
import base64
import contextlib
import datetime
import getpass
import gzip
import hashlib
import hmac
import http.server
import io
import ipaddress
import json
import mimetypes
import os
import queue
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, OrderedDict, defaultdict

import offsite

APP_NAME = "Conti's Review"
VERSION = '2.0.0'
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)

# 100,000 is the most Cloudflare Workers' Web Crypto PBKDF2 allows; using it here keeps
# password hashes portable between this server and the Workers + D1 backend.
# Verification always uses the count stored in the hash string.
PBKDF2_ITERATIONS = 100_000
MIN_PASSWORD = 8
MAX_PASSWORD = 256
MAX_JSON_BYTES = 16 * 1024           # every endpoint except PUT /api/progress
# A body has 30 s plus 1 s per 32 KB to arrive: 88 s for the largest progress upload, so about 22 KB/s (180 kbit/s)
# is enough. Keep this above the app's own timeouts (www/js/account.js), or it would drop a report that got a 408.
BODY_SECONDS = 30
BODY_BYTES_PER_SECOND = 32 * 1024
MAX_CONNECTIONS = 128                # each needs up to 4 open files; the limit is set in deploy/com.daybreak.server.plist
MAX_LIMIT_ENTRIES = 100_000          # addresses or emails counted at once by each rate limit; see RateLimiter
LOG_MAX_BYTES = 5 * 1024 * 1024      # then LOG_FILE becomes LOG_FILE.1, replacing the last one
REPORT_REASONS = ('wrong-answer', 'typo', 'unclear', 'explanation', 'other', 'app-bug')
EXCLUDED_SYNC_KEYS = ('sat-app:report-queue', 'sat-app:auth')
EXCLUDED_SYNC_PREFIX = 'sat-app:sync-'      # client-side sync bookkeeping
MIN_AGE = 13
RESET_TTL = 3600                     # seconds a password-reset link works
MAIL_API_URL = 'https://api.resend.com/emails'
MAIL_JOBS = 100                      # reset requests waiting at once; more are dropped
EMAIL_RE = re.compile(r'^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,63}$')

EXTRA_TYPES = {
    '.webmanifest': 'application/manifest+json',
    '.json': 'application/json',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
}
# Text files worth compressing: questions.json is ~9 MB raw, ~2.3 MB gzipped.
GZIP_EXT = ('.json', '.js', '.css', '.html', '.svg', '.txt', '.md')
_gzip_cache = {}  # fs path -> (mtime_ns, size, compressed bytes)
_gzip_lock = threading.Lock()


def gzipped(fs_path, st):
    """Compressed bytes for a static file, cached until the file changes."""
    key = (st.st_mtime_ns, st.st_size)
    with _gzip_lock:
        hit = _gzip_cache.get(fs_path)
    if hit and hit[:2] == key:
        return hit[2]
    with open(fs_path, 'rb') as f:
        data = gzip.compress(f.read(), compresslevel=6, mtime=0)
    with _gzip_lock:
        _gzip_cache[fs_path] = (*key, data)
    return data


NO_CACHE = ('/', '/index.html', '/landing.html', '/sw.js', '/config.js', '/manifest.json')

CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self' https:",
    "frame-src https://www.desmos.com",
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
])


# ---------------------------------------------------------------- config

def parse_rate(spec, default):
    """'10/300' -> (10, 300): at most 10 events per 300 seconds."""
    try:
        n, per = spec if isinstance(spec, (tuple, list)) else str(spec).split('/')
        n, per = int(n), int(per)
        if n > 0 and per > 0:
            return n, per
    except (ValueError, AttributeError):
        pass
    return default


def load_env_file(path):
    """KEY=VALUE lines; '#' comments; existing environment variables win."""
    if not path or not os.path.isfile(path):
        return
    with open(path, encoding='utf-8') as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


class Config:
    def __init__(self, **kw):
        env = os.environ.get
        self.host = kw.get('host') or env('HOST', '127.0.0.1')
        self.port = int(kw.get('port') if kw.get('port') is not None else env('PORT', '8765'))
        self.db_path = os.path.expanduser(kw.get('db_path') or env('DB_PATH', os.path.join(HERE, 'data', 'daybreak.sqlite3')))
        self.static_dir = os.path.abspath(os.path.expanduser(kw.get('static_dir') or env('STATIC_DIR', os.path.join(REPO, 'www'))))
        origins = kw.get('allowed_origins')
        if origins is None:
            origins = env('ALLOWED_ORIGINS', '')
        if isinstance(origins, str):
            origins = [o.strip().rstrip('/') for o in origins.split(',') if o.strip()]
        self.allowed_origins = set(origins)
        self.admin_token = kw.get('admin_token', env('ADMIN_TOKEN', '')) or ''
        tp = kw.get('trust_proxy')
        self.trust_proxy = (str(env('TRUST_PROXY', '0')).lower() in ('1', 'true', 'yes')) if tp is None else bool(tp)
        self.token_ttl = int(float(kw.get('token_ttl_days') or env('TOKEN_TTL_DAYS', '90')) * 86400)
        self.max_progress = int(kw.get('max_progress_bytes') or env('MAX_PROGRESS_BYTES', '1900000'))
        self.rate_login = parse_rate(kw.get('rate_login') or env('RATE_LIMIT_LOGIN', ''), (10, 300))
        self.rate_signup = parse_rate(kw.get('rate_signup') or env('RATE_LIMIT_SIGNUP', ''), (5, 3600))
        self.rate_report = parse_rate(kw.get('rate_report') or env('RATE_LIMIT_REPORT', ''), (20, 3600))
        self.rate_forgot = parse_rate(kw.get('rate_forgot') or env('RATE_LIMIT_FORGOT', ''), (5, 3600))
        # Password-reset emails, sent with Resend. Off until all three are set.
        self.mail_key = kw.get('mail_key', env('RESEND_API_KEY', '')) or ''
        self.mail_from = kw.get('mail_from', env('MAIL_FROM', '')) or ''
        # Never taken from the request: a forged Host header would put someone else's site in the email.
        self.app_url = (kw.get('app_url', env('APP_URL', '')) or '').rstrip('/')
        self.mail_api_url = kw.get('mail_api_url') or env('MAIL_API_URL', '') or MAIL_API_URL    # tests use a fake one
        self.mail_on = bool(self.mail_key and self.mail_from and self.app_url)
        lb = kw.get('login_backups')
        self.login_backups = (env('LOGIN_BACKUPS', '').lower() in ('1', 'true', 'yes')) if lb is None else bool(lb)
        self.log_file = env('LOG_FILE', '')
        self.iterations = PBKDF2_ITERATIONS   # fixed: see PBKDF2_ITERATIONS


# ---------------------------------------------------------------- storage

# AUTOINCREMENT: a deleted account's id is never given to another one, so a request that was
# already under way can't write into someone else's account.
USERS_TABLE = """
CREATE TABLE IF NOT EXISTS %s (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER,
  entitlements  TEXT NOT NULL DEFAULT '{}'   -- JSON (see DEFAULT_ENTITLEMENTS); a payment webhook will write here
);
"""

SCHEMA = USERS_TABLE % 'users' + """
CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,             -- sha256 of the token in the emailed link
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS progress (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,             -- ms since epoch
  size       INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY,
  client_id   TEXT UNIQUE,                 -- lets offline clients retry without duplicates
  created_at  INTEGER NOT NULL,
  question_id TEXT,
  skill       TEXT,
  section     TEXT,
  reason      TEXT NOT NULL,
  message     TEXT NOT NULL DEFAULT '',
  email       TEXT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  app_version TEXT,
  user_agent  TEXT,
  status      TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX IF NOT EXISTS reports_status ON reports(status, created_at);
"""

# Entitlements shape (server/API.md, "Entitlements"); workers/src/api.js uses the same one.
#   plan         'free' | 'pass'
#   earlyAccess  true during early access: no pass reminders (turned off for new accounts on launch day)
#   pass         null | {'until': 'YYYY-MM-DD', 'kind': 'test-date', 'orderId': str}
#                active through the end of `until` in the student's local time; the app checks the date.
# Nothing in the app is locked: the pass turns off the reminders and marks the account as a supporter.
DEFAULT_ENTITLEMENTS = {'plan': 'free', 'earlyAccess': True, 'pass': None}
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def entitlements_of(raw):
    """Stored JSON text -> entitlements with the defaults filled in. Bad JSON or a non-object counts as {}."""
    try:
        ent = json.loads(raw or '{}')
    except ValueError:
        ent = {}
    if not isinstance(ent, dict):
        ent = {}
    return {**DEFAULT_ENTITLEMENTS, **ent}


def clean_pass_date(value):
    """'YYYY-MM-DD' that is a real calendar date, else ValueError."""
    value = str(value or '').strip()
    if not DATE_RE.match(value):
        raise ValueError('use a date like 2027-03-06')
    datetime.date.fromisoformat(value)
    return value


def with_pass(ent, until, order_id=None):
    """Entitlements with a Test-Date Pass through the end of `until`. A payment webhook will call this."""
    until = clean_pass_date(until)
    order_id = str(order_id or ('manual-' + until)).strip()[:120]
    return {**ent, 'plan': 'pass', 'pass': {'until': until, 'kind': 'test-date', 'orderId': order_id}}


def without_pass(ent):
    """Entitlements with the pass removed (refund, chargeback, admin revoke)."""
    return {**ent, 'plan': 'free', 'pass': None}


class Store:
    def __init__(self, path):
        self.path = path
        d = os.path.dirname(os.path.abspath(path))
        os.makedirs(d, exist_ok=True)
        with self.connect() as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript(SCHEMA)
            self._stop_reusing_user_ids(db)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    @staticmethod
    def _stop_reusing_user_ids(db):
        """Rebuild a users table made without AUTOINCREMENT, keeping every row and id."""
        def outdated():
            sql, = db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").fetchone()
            return 'AUTOINCREMENT' not in sql.upper()
        if not outdated():
            return
        db.execute('PRAGMA foreign_keys=OFF')   # or dropping the old table would cascade
        db.execute('BEGIN IMMEDIATE')
        try:
            if outdated():                      # another process may have done it while we waited
                columns = ', '.join(r['name'] for r in db.execute('PRAGMA table_info(users)'))
                db.execute(USERS_TABLE % 'users_new')
                db.execute('INSERT INTO users_new (%s) SELECT %s FROM users' % (columns, columns))
                db.execute('DROP TABLE users')
                db.execute('ALTER TABLE users_new RENAME TO users')
            db.execute('COMMIT')
        except BaseException:
            db.execute('ROLLBACK')
            raise
        finally:
            db.execute('PRAGMA foreign_keys=ON')

    def connect(self):
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA busy_timeout=10000')
        db.execute('PRAGMA secure_delete=ON')   # overwrite deleted data in this file (backups leave it out by themselves)
        return _Closing(db)


class _Closing:
    """Context manager that closes the connection (sqlite3's own only commits)."""
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        return self.db

    def __exit__(self, *exc):
        self.db.close()


def now_ms():
    return int(time.time() * 1000)


def hash_password(password, iterations=PBKDF2_ITERATIONS, salt=None):
    salt = salt or secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, iterations)
    return 'pbkdf2_sha256$%d$%s$%s' % (iterations, base64.b64encode(salt).decode(), base64.b64encode(dk).decode())


def verify_password(password, stored):
    try:
        algo, iters, salt_b64, hash_b64 = stored.split('$')
        if algo != 'pbkdf2_sha256':
            return False
        dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), base64.b64decode(salt_b64), int(iters))
        return hmac.compare_digest(dk, base64.b64decode(hash_b64))
    except (ValueError, TypeError):
        return False


_DUMMY_HASH = None


def dummy_hash(iterations):
    """Used when an email isn't registered so login takes the same time either way."""
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_hex(16), iterations)
    return _DUMMY_HASH


def new_token():
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')


def token_digest(token):
    return hashlib.sha256(token.encode('ascii', 'ignore')).hexdigest()


# ---------------------------------------------------------------- backups

BACKUP_KEEP = {'daily': 14, 'login': 20}   # newest copies kept of each automatic kind
BACKUP_RESERVE = 5 * 1024 ** 3   # bytes an automatic backup must leave free on the disk
BACKUP_DB_WAIT = 30              # seconds to wait for a locked database
BACKUP_LOCK_WAIT = 600           # seconds to wait for another automatic backup
LOGIN_BACKUP_PAUSE = 300         # seconds from the end of a login backup to the next: each copies the whole database
LOGIN_BACKUP_LOG_EVERY = 86400   # seconds between log lines while login backups keep failing


class BackupError(Exception):
    """Its text goes to the log: one line, no personal data."""


def copy_database(db_path, dest, check=lambda needed: None):
    """Consistent copy of a live database, without the deleted data its file can still hold. `dest` appears only
    once the copy is complete and has passed SQLite's integrity check. `check(bytes still to write)` is called
    throughout and may raise to stop."""
    if os.path.exists(dest) and os.path.samefile(db_path, dest):
        raise BackupError('the destination is the live database')
    tmp = dest + '.partial'
    uri = 'file:%s?mode=rw' % urllib.parse.quote(os.path.abspath(db_path))    # rw: never create a missing database
    src = sqlite3.connect(uri, uri=True, timeout=BACKUP_DB_WAIT, isolation_level=None)
    try:
        # A locked or missing database gives its error here, before anything is written.
        src.execute('SELECT 1 FROM users LIMIT 1').fetchone()
        check(src.execute('PRAGMA page_count').fetchone()[0] * src.execute('PRAGMA page_size').fetchone()[0])
        os.close(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        try:
            # Writes one snapshot's live rows straight to tmp: no other temporary copy, and (WAL) no writer waits.
            src.set_progress_handler(lambda: check(0), 100)
            src.execute('VACUUM INTO ?', (tmp,))
            src.close()
            check(0)
            out = sqlite3.connect(tmp, isolation_level=None)
            try:
                out.set_progress_handler(lambda: check(0), 10_000)
                if out.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                    raise BackupError("the copy failed SQLite's integrity check")
            finally:
                out.close()
            with open(tmp, 'rb') as f:
                os.fsync(f.fileno())        # VACUUM INTO may leave this to us
            os.replace(tmp, dest)
        except BaseException as e:
            for suffix in ('', '-journal', '-wal', '-shm'):
                if os.path.exists(tmp + suffix):
                    os.remove(tmp + suffix)
            if isinstance(e, sqlite3.OperationalError):
                check(0)        # if check() stopped it, SQLite only says "interrupted": give the real reason
            raise
    finally:
        src.close()


def backup_files(folder, kind, suffix=''):
    """Names of this kind's own backups in `folder`, oldest first. Never links, folders or other names."""
    pattern = re.compile(r'daybreak-%s-[0-9]{8}-[0-9]{6}-[0-9]{6}Z\.sqlite3%s' % (kind, suffix))
    with os.scandir(folder) as entries:
        return sorted(e.name for e in entries if pattern.fullmatch(e.name) and e.is_file(follow_symlinks=False))


def lock_backups(folder, cancelled):
    """Wait for the lock shared by the daily job and the server. Closing the returned file releases it."""
    import fcntl    # not on Windows, where the rest of the server still runs
    lock = open(os.path.join(folder, '.lock'), 'a')
    deadline = time.monotonic() + BACKUP_LOCK_WAIT
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return lock
        except BlockingIOError:
            if cancelled() or time.monotonic() > deadline:
                lock.close()
                raise BackupError('another backup was still running')
        time.sleep(0.1)


def auto_backup(db_path, kind, cancelled=lambda: False):
    """Make a 'daily' or 'login' backup in backups/ next to the database, then delete that kind's oldest
    ones. Returns its path. Raises BackupError, leaving the earlier backups as they were."""
    folder = os.path.join(os.path.dirname(os.path.abspath(db_path)), 'backups')

    def check(needed):
        if cancelled():
            raise BackupError('stopped because the server is shutting down')
        if shutil.disk_usage(folder).free < needed + BACKUP_RESERVE:
            raise BackupError('not enough free disk space (it must leave %d GB free)' % (BACKUP_RESERVE // 1024 ** 3))

    try:
        os.makedirs(folder, 0o700, exist_ok=True)
        with lock_backups(folder, cancelled):
            for name in backup_files(folder, '(daily|login)', r'\.partial(-journal|-wal|-shm)?'):
                os.remove(os.path.join(folder, name))    # from a run that was killed: we hold the lock
            stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S-%fZ')
            new = 'daybreak-%s-%s.sqlite3' % (kind, stamp)
            copy_database(db_path, os.path.join(folder, new), check)
            others = [name for name in backup_files(folder, kind) if name != new]
            for name in others[:-(BACKUP_KEEP[kind] - 1)]:
                try:
                    os.remove(os.path.join(folder, name))
                except OSError as e:        # the new backup is fine, so this isn't a failed run
                    log("Old backup %s couldn't be deleted: %s" % (name, e.strerror))
    except sqlite3.Error as e:
        raise BackupError('stopped because the server is shutting down' if cancelled() else str(e))
    except OSError as e:
        raise BackupError('%s (%s)' % (e.strerror, os.path.basename(str(e.filename or folder))))
    return os.path.join(folder, new)


def log_line(text):
    return '%s %s' % (time.strftime('%Y-%m-%d %H:%M:%S'), text)


def log(text):
    with contextlib.suppress(Exception):    # on a full disk the log can't be written: carry on without it
        sys.stderr.write(log_line(text + '\n'))


def rotate_log(path):
    """Cap the log. launchd opens it only when it starts us, so we swap the file under stderr ourselves."""
    try:
        if not path or os.fstat(2).st_size < LOG_MAX_BYTES:
            return
        if os.path.exists(path):
            os.replace(path, path + '.1')
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        os.dup2(fd, 2)
        os.close(fd)
    except OSError:
        pass        # tried again in half a second


class LoginBackups:
    """One background thread that backs up after logins and logouts. Requests that arrive during a backup
    or the pause after it share the next one, so each is covered by a backup that started after it. A failed
    one is tried again after the pause."""
    def __init__(self, db_path):
        self.db_path = db_path
        # On disk while a backup is due, so that one cut off by a stop or a crash is made at the next start.
        self.due = os.path.join(os.path.dirname(os.path.abspath(db_path)), 'backups', '.login-backup-due')
        self.lock = threading.Lock()    # keeps `due` and `wanted` in step
        self.wanted = threading.Event()
        self.stopping = threading.Event()
        if os.path.exists(self.due):
            self.wanted.set()
        self.thread = threading.Thread(target=self._run, name='login-backups', daemon=True)
        self.thread.start()
        offsite.resume(db_path)     # `due` is about backups to make; this is about one still to upload

    def request(self):
        with self.lock:
            with contextlib.suppress(OSError):      # a login must never fail because of this
                os.makedirs(os.path.dirname(self.due), 0o700, exist_ok=True)
                open(self.due, 'a').close()
            self.wanted.set()

    def stop(self):
        self.stopping.set()
        self.wanted.set()
        self.thread.join(4)     # normally far less; launchd soon kills a job that doesn't stop

    def _run(self):
        log_again = 0
        while True:
            self.wanted.wait()
            if self.stopping.is_set():
                return
            self.wanted.clear()
            try:
                path = auto_backup(self.db_path, 'login', self.stopping.is_set)
            except Exception as e:
                self.wanted.set()
                if time.monotonic() >= log_again:
                    log('Login backup failed: %s' % (e if isinstance(e, BackupError) else type(e).__name__))
                    log_again = time.monotonic() + LOGIN_BACKUP_LOG_EVERY
            else:
                log_again = 0
                offsite.backup_finished(path, 'login')
                with self.lock, contextlib.suppress(OSError):
                    if not self.wanted.is_set():
                        os.remove(self.due)
            self.stopping.wait(LOGIN_BACKUP_PAUSE)


# ---------------------------------------------------------------- password-reset emails

def reset_email(link):
    """(subject, text, html). workers/src/api.js sends the same words."""
    intro = 'Someone asked to reset the password of your %s account. To choose a new one, open this link:' % APP_NAME
    outro = 'The link works once, for one hour. If you didn\'t ask for this, ignore this email: your password stays the same.'
    return ('Reset your %s password' % APP_NAME, '%s\n\n%s\n\n%s\n' % (intro, link, outro),
            '<p>%s</p><p><a href="%s">Choose a new password</a></p><p>%s</p>' % (intro, link, outro))


def send_email(cfg, to, subject, text, html):
    body = json.dumps({'from': cfg.mail_from, 'to': [to], 'subject': subject, 'text': text, 'html': html}).encode('utf-8')
    req = urllib.request.Request(cfg.mail_api_url, data=body, method='POST', headers={
        'Authorization': 'Bearer ' + cfg.mail_key, 'Content-Type': 'application/json',
        'User-Agent': '%s/%s' % (APP_NAME, VERSION)})       # Resend refuses requests without one
    with urllib.request.urlopen(req, timeout=20) as res:
        res.read()


class ResetMailer:
    """One background thread that looks up the address, stores the token and sends the email. The request is
    answered before any of that, so neither the answer nor its timing says whether an account exists."""
    def __init__(self, cfg, store):
        self.cfg = cfg
        self.store = store
        self.jobs = queue.Queue(MAIL_JOBS)
        threading.Thread(target=self._run, name='reset-mailer', daemon=True).start()

    def request(self, email):
        try:
            self.jobs.put_nowait(email)
        except queue.Full:
            log('Password reset dropped: too many are waiting')

    def _run(self):
        while True:
            email = self.jobs.get()
            try:
                self._send(email)
            except Exception as e:      # the log gets no address and no token
                log('Password reset email failed: %s' % (
                    'HTTP %d' % e.code if isinstance(e, urllib.error.HTTPError) else type(e).__name__))
            finally:
                self.jobs.task_done()

    def _send(self, email):
        token = new_token()
        t = int(time.time())
        with self.store.connect() as db:
            db.execute('DELETE FROM password_resets WHERE expires_at <= ?', (t,))
            added = db.execute('INSERT INTO password_resets (token_hash, user_id, expires_at) '
                               'SELECT ?, id, ? FROM users WHERE email = ?', (token_digest(token), t + RESET_TTL, email)).rowcount
        if added:
            # After the #, so the token never reaches a server log or a Referer header.
            send_email(self.cfg, email, *reset_email('%s/index.html#reset=%s' % (self.cfg.app_url, token)))


# ---------------------------------------------------------------- rate limit

def rate_key(ip):
    """What a per-client rate limit counts: an IPv4 address, or an IPv6 /64, since one
    connection holds a whole /64. Unreadable values all share one limit."""
    try:
        addr = ipaddress.ip_address(ip.split('%', 1)[0])     # drop a zone id
    except ValueError:
        return 'unknown'
    if addr.version == 4:
        return str(addr)
    if addr.ipv4_mapped:
        return str(addr.ipv4_mapped)
    return str(ipaddress.IPv6Address(addr.packed[:8] + bytes(8))) + '/64'


class RateLimiter:
    """Entries go once their window has passed. If a bucket fills up all the same, keys it doesn't hold yet are
    refused until one goes: forgetting an entry instead would give whoever sent the flood fresh guesses."""
    def __init__(self):
        self.buckets = defaultdict(OrderedDict)     # bucket -> key -> times of its events; oldest last event first
        self.lock = threading.Lock()

    def hit(self, bucket, key, limit):
        """Record an event; return seconds to wait if over the limit, else 0. A bucket has one limit."""
        n, per = limit
        t = time.monotonic()
        with self.lock:
            entries = self.buckets[bucket]
            while entries and next(iter(entries.values()))[-1] <= t - per:
                entries.popitem(last=False)
            times = [x for x in entries.get(key, ()) if x > t - per]
            if len(times) >= n:
                free = times[0]
            elif not times and len(entries) >= MAX_LIMIT_ENTRIES:
                free = next(iter(entries.values()))[-1]
            else:
                entries[key] = times + [t]
                entries.move_to_end(key)
                return 0
            return max(1, int(free + per - t) + 1)


# ---------------------------------------------------------------- HTTP

class ApiError(Exception):
    def __init__(self, status, message, code=None, headers=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code or {400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 408: 'timeout',
                             409: 'conflict', 411: 'length_required', 413: 'too_large',
                             429: 'rate_limited'}.get(status, 'error')
        self.headers = headers or {}


class RequestReader(io.RawIOBase):
    """Reads a socket until `deadline`, however slowly the bytes come. (A socket timeout restarts with each byte.)"""
    deadline = 0

    def __init__(self, sock):
        self.sock = sock

    def readable(self):
        return True

    def readinto(self, buf):
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise socket.timeout('timed out')
        usual = self.sock.gettimeout()
        self.sock.settimeout(left)
        try:
            return self.sock.recv_into(buf)
        finally:
            self.sock.settimeout(usual)


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = 'Daybreak/' + VERSION
    sys_version = ''
    protocol_version = 'HTTP/1.1'
    timeout = 30            # seconds to wait for a request and its headers, and for each write
    headers = None          # of the latest request
    disable_nagle_algorithm = True      # headers and body are two writes: without this, 40 ms more on a reused connection

    extensions_map = dict(http.server.SimpleHTTPRequestHandler.extensions_map, **EXTRA_TYPES)

    # The static directory is passed in by Server's BoundHandler subclass.

    # ---------- plumbing
    @property
    def cfg(self):
        return self.server.cfg

    def setup(self):
        super().setup()
        self.rfile.close()      # the socket stays open
        self.rfile = io.BufferedReader(RequestReader(self.connection))

    def read_within(self, seconds):
        self.rfile.raw.deadline = time.monotonic() + seconds

    def handle_one_request(self):
        idle = self.headers is not None     # it has carried a request before this one
        self.headers = None
        self._body_read = False
        try:
            self.server.track(self.connection, idle=idle)
            self.read_within(self.timeout)
            super().handle_one_request()
            if self.body_unread():
                self.close_unread()
        except ConnectionError:     # the visitor left, or was dropped to make room
            self.close_connection = True

    def parse_request(self):
        if not super().parse_request():
            return False
        self.visitor = rate_key(self.client_ip())
        self.server.track(self.connection, self.visitor)
        if re.fullmatch('[0-9]*', self.headers.get('Content-Length', '').strip()):
            return True
        if self.path.startswith('/api/'):
            self.send_json(400, {'error': 'Bad Content-Length.', 'code': 'bad_request'})
        else:
            self.send_error(400)
        return False

    def handle_expect_100(self):    # without end_headers(), which is for the answer itself
        self.wfile.write(b'HTTP/1.1 100 Continue\r\n\r\n')
        return True

    def body_unread(self):
        return self.headers is not None and not self._body_read and bool(
            self.headers.get('Transfer-Encoding') or self.headers.get('Content-Length', '0') not in ('', '0'))

    def close_unread(self):
        """Answered without reading the body: close, or it would be taken for the next request. Closing at once
        would reset the connection, and the visitor could lose the answer."""
        self.close_connection = True
        try:
            self.connection.shutdown(socket.SHUT_WR)
            self.read_within(2)
            while self.rfile.read1(65536):
                pass
        except OSError:
            pass

    def log_message(self, fmt, *args):
        args = tuple(a[:300] if isinstance(a, str) else a for a in args)    # keeps the status after a long address
        text = '%s %s' % (self.client_ip(), (fmt % args)[:500])
        log(''.join(c for c in text if c.isprintable()))

    def client_ip(self):
        headers = getattr(self, 'headers', None)
        if self.cfg.trust_proxy and headers is not None:
            cf = headers.get('CF-Connecting-IP', '')    # set by Cloudflare Tunnel
            if cf:
                return cf.strip()[:64]
            fwd = headers.get('X-Forwarded-For', '')     # tailscale serve / funnel
            if fwd:
                return fwd.split(',')[-1].strip()[:64]
        return self.client_address[0]

    def cors_origin(self):
        headers = getattr(self, 'headers', None)
        origin = ((headers.get('Origin') if headers is not None else '') or '').rstrip('/')
        if origin and (origin in self.cfg.allowed_origins or '*' in self.cfg.allowed_origins):
            return origin
        return None

    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'strict-origin-when-cross-origin')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
        self.send_header('Content-Security-Policy', CSP)
        headers = getattr(self, 'headers', None)
        if headers is not None and headers.get('X-Forwarded-Proto') == 'https':
            self.send_header('Strict-Transport-Security', 'max-age=31536000')
        if getattr(self, 'path', '').startswith('/api/'):
            self.send_header('Cache-Control', 'no-store')
            origin = self.cors_origin()
            if origin:
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Vary', 'Origin')
        if self.body_unread() and not self.close_connection:
            self.send_header('Connection', 'close')     # or a proxy would send it another visitor's request
        super().end_headers()

    def send_json(self, status, obj, headers=None):
        body = json.dumps(obj, separators=(',', ':')).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def read_body(self, limit):
        """The body's bytes, or the ApiError that read_json() will raise: logout works whatever the body."""
        if self.headers.get('Transfer-Encoding'):
            return ApiError(411, 'Send a Content-Length body, not chunked.')
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            return ApiError(400, 'Bad Content-Length.')
        if length > limit:
            return ApiError(413, 'Request body is too large (limit %d bytes).' % limit)
        self.read_within(BODY_SECONDS + length / BODY_BYTES_PER_SECOND)
        try:
            raw = self.rfile.read(length) if length > 0 else b''
        except socket.timeout:
            return ApiError(408, 'The connection is too slow. Try again.')
        if len(raw) < length:
            raise ConnectionAbortedError('the visitor left before sending all of it')
        self._body_read = True
        return raw

    def read_json(self):
        if isinstance(self.body, ApiError):
            raise self.body
        if not self.body:
            return {}
        try:
            data = json.loads(self.body.decode('utf-8'))
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, 'Body must be JSON.')
        if not isinstance(data, dict):
            raise ApiError(400, 'Body must be a JSON object.')
        return data

    def rate(self, bucket, key, limit):
        wait = self.server.limiter.hit(bucket, key, limit)
        if wait:
            raise ApiError(429, 'Too many attempts. Try again in %d seconds.' % wait,
                           headers={'Retry-After': str(wait)})

    def bearer(self):
        auth = self.headers.get('Authorization') or ''
        if auth.lower().startswith('bearer '):
            return auth[7:].strip()
        return ''

    def current_user(self, db, required=True):
        token = self.bearer()
        if token:
            row = db.execute(
                'SELECT u.*, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id '
                'WHERE s.token_hash = ? AND s.expires_at > ?', (token_digest(token), int(time.time()))).fetchone()
            if row:
                db.execute('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?', (int(time.time()), row['token_hash']))
                return row
        if required:
            raise ApiError(401, 'Log in again to continue.')
        return None

    def with_db(self, work):
        """work(db). The database is never open while waiting for the visitor."""
        self.server.track(self.connection, self.visitor, working=True)
        try:
            with self.server.store.connect() as db:
                return work(db)
        finally:
            self.server.track(self.connection, self.visitor)

    # ---------- dispatch
    def do_OPTIONS(self):
        if self.path.startswith('/api/'):
            self.send_response(204)
            if self.cors_origin():
                self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
                self.send_header('Access-Control-Max-Age', '600')
            self.send_header('Content-Length', '0')
            self.end_headers()
        else:
            self.send_error(405)

    def do_GET(self):
        if self.path.startswith('/api/'):
            return self.api('GET')
        return self.static(head=False)

    def do_HEAD(self):
        if self.path.startswith('/api/'):
            return self.api('GET')
        return self.static(head=True)

    def do_POST(self):
        return self.api('POST') if self.path.startswith('/api/') else self.send_error(405)

    def do_PUT(self):
        return self.api('PUT') if self.path.startswith('/api/') else self.send_error(405)

    def do_DELETE(self):
        return self.api('DELETE') if self.path.startswith('/api/') else self.send_error(405)

    def api(self, method):
        path = urllib.parse.urlsplit(self.path).path.rstrip('/')
        route = ROUTES.get((method, path))
        self._cache = None
        try:
            if route is None:
                if any(p == path for (_, p) in ROUTES):
                    raise ApiError(405, 'Method not allowed.', code='method_not_allowed')
                raise ApiError(404, 'No such endpoint.')
            if route in BODY_ROUTES:
                if BODY_ROUTES[route]:
                    bucket, limit = BODY_ROUTES[route]
                    self.rate(bucket, self.visitor, getattr(self.cfg, limit))
                if route in (r_put_progress, r_delete_account):
                    self.with_db(self.current_user)     # and again in the route: the body can take a while
                self.body = self.read_body(self.cfg.max_progress if route is r_put_progress else MAX_JSON_BYTES)
            status, obj = self.with_db(lambda db: route(self, db))
            self.send_json(status, obj)
        except ApiError as e:
            self.send_json(e.status, {'error': e.message, 'code': e.code}, e.headers)
        except (ConnectionError, socket.timeout):   # nobody to answer
            raise
        except Exception as e:  # pragma: no cover - logged, generic message to client
            self.log_error('API error on %s %s: %r', method, path, e)
            self.send_json(500, {'error': 'Server error.', 'code': 'server_error'})

    # ---------- static
    def static(self, head):
        path = urllib.parse.urlsplit(self.path).path
        if path in NO_CACHE or path.endswith('.html'):
            self._cache = 'no-cache'
        elif '/vendor/' in path or '/icons/' in path:
            self._cache = 'public, max-age=604800'
        else:
            self._cache = 'no-cache'
        # never serve dotfiles (e.g. .DS_Store, .git)
        if any(part.startswith('.') for part in path.split('/') if part):
            return self.send_error(404)
        if self._send_gzip(head):
            return None
        if head:
            return super().do_HEAD()
        return super().do_GET()

    def _send_gzip(self, head):
        """Serve a compressible file gzipped when the client accepts it. False = not handled."""
        if 'gzip' not in (self.headers.get('Accept-Encoding') or '').lower():
            return False
        fs_path = self.translate_path(self.path)
        if os.path.isdir(fs_path):
            fs_path = os.path.join(fs_path, 'index.html')
        if not fs_path.endswith(GZIP_EXT) or not os.path.isfile(fs_path):
            return False
        st = os.stat(fs_path)
        if st.st_size < 1024:
            return False
        last_mod = self.date_time_string(int(st.st_mtime))
        if self.headers.get('If-Modified-Since') == last_mod and 'If-None-Match' not in self.headers:
            self.send_response(304)
            self.send_header('Vary', 'Accept-Encoding')
            self.end_headers()
            return True
        body = gzipped(fs_path, st)
        self.send_response(200)
        self.send_header('Content-Type', self.guess_type(fs_path))
        self.send_header('Content-Encoding', 'gzip')
        self.send_header('Vary', 'Accept-Encoding')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Last-Modified', last_mod)
        self.end_headers()
        if not head:
            self.wfile.write(body)
        return True

    def send_response(self, code, message=None):
        super().send_response(code, message)
        cache = getattr(self, '_cache', None)
        if cache and not getattr(self, 'path', '/api/').startswith('/api/'):
            self.send_header('Cache-Control', cache)

    def list_directory(self, path):
        self.send_error(404)
        return None


# ---------------------------------------------------------------- routes

def user_json(row):
    return {'email': row['email'], 'createdAt': row['created_at'] * 1000, 'entitlements': entitlements_of(row['entitlements'])}


def issue_token(h, db, user_id):
    token = new_token()
    t = int(time.time())
    db.execute('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES (?,?,?,?,?)',
               (token_digest(token), user_id, t, t + h.cfg.token_ttl, t))
    db.execute('DELETE FROM sessions WHERE expires_at <= ?', (t,))
    return token


def clean_email(data):
    email = str(data.get('email') or '').strip().lower()
    if len(email) > 254 or not EMAIL_RE.match(email):
        raise ApiError(400, 'Enter a valid email address.', code='bad_email')
    return email


def clean_password(data):
    pw = data.get('password')
    if not isinstance(pw, str) or len(pw) < MIN_PASSWORD:
        raise ApiError(400, 'Use a password of at least %d characters.' % MIN_PASSWORD, code='weak_password')
    if len(pw) > MAX_PASSWORD:
        raise ApiError(400, 'That password is too long.', code='bad_password')
    return pw


def check_age(data):
    """`birth` is 'YYYY-MM'. It is checked and never stored. The birthday month itself still counts as under
    age, because the day isn't asked."""
    m = re.fullmatch(r'([0-9]{4})-(0[1-9]|1[0-2])', str(data.get('birth') or ''))
    now = datetime.datetime.now(datetime.timezone.utc)
    months = (now.year - int(m[1])) * 12 + now.month - int(m[2]) if m else -1
    if not 0 <= months <= 120 * 12:
        raise ApiError(400, 'Enter your birth month and year. If you don\'t see those fields, reload the app.', code='bad_birth')
    if months <= MIN_AGE * 12:
        raise ApiError(403, 'We can\'t create an account for you. You can keep practicing without one.', code='too_young')


def r_health(h, db):
    return 200, {'ok': True, 'name': APP_NAME, 'version': VERSION, 'time': now_ms()}


def r_signup(h, db):
    data = h.read_json()
    check_age(data)
    email, pw = clean_email(data), clean_password(data)
    pw_hash = hash_password(pw, h.cfg.iterations)
    try:
        cur = db.execute('INSERT INTO users (email, password_hash, created_at, entitlements) VALUES (?,?,?,?)',
                         (email, pw_hash, int(time.time()), json.dumps(DEFAULT_ENTITLEMENTS)))
    except sqlite3.IntegrityError:
        raise ApiError(409, 'An account with that email already exists. Log in instead.', code='email_taken')
    token = issue_token(h, db, cur.lastrowid)
    row = db.execute('SELECT * FROM users WHERE id = ?', (cur.lastrowid,)).fetchone()
    h.server.request_backup()
    return 201, {'token': token, 'user': user_json(row)}


def r_login(h, db):
    data = h.read_json()
    email = str(data.get('email') or '').strip().lower()
    # Hashed: a short key whatever was sent, and never the same for two emails.
    email_key = hashlib.sha256(email.encode('utf-8', 'surrogatepass')).hexdigest()
    h.rate('login-email', email_key, (h.cfg.rate_login[0] * 2, h.cfg.rate_login[1]))
    pw = data.get('password') if isinstance(data.get('password'), str) else ''
    row = db.execute('SELECT * FROM users WHERE email = ?', (email,)).fetchone() if email else None
    ok = verify_password(pw[:MAX_PASSWORD], row['password_hash'] if row else dummy_hash(h.cfg.iterations))
    if not row or not ok:
        raise ApiError(401, 'That email and password don\'t match an account.', code='bad_credentials')
    db.execute('UPDATE users SET last_login_at = ? WHERE id = ?', (int(time.time()), row['id']))
    token = issue_token(h, db, row['id'])
    h.server.request_backup()
    return 200, {'token': token, 'user': user_json(row)}


def r_logout(h, db):
    token = h.bearer()
    if token:
        # Expired sessions don't count as a logout; issue_token() deletes them.
        cur = db.execute('DELETE FROM sessions WHERE token_hash = ? AND expires_at > ?', (token_digest(token), int(time.time())))
        if cur.rowcount:
            h.server.request_backup()
    return 200, {'ok': True}


def r_forgot(h, db):
    if not h.cfg.mail_on:
        raise ApiError(503, 'Password reset by email isn\'t available right now.', code='mail_off')
    email = clean_email(h.read_json())
    # Counted whether or not there is an account, so a 429 says nothing about that either.
    h.rate('forgot-email', hashlib.sha256(email.encode('utf-8', 'surrogatepass')).hexdigest(), h.cfg.rate_forgot)
    h.server.mailer.request(email)
    return 200, {'ok': True}


def r_reset(h, db):
    data = h.read_json()
    digest = token_digest(str(data.get('token') or ''))
    bad = ApiError(400, 'This link has expired or was already used. Ask for a new one.', code='bad_token')
    find = ('SELECT u.id, u.email FROM password_resets p JOIN users u ON u.id = p.user_id '
            'WHERE p.token_hash = ? AND p.expires_at > ?')
    if not db.execute(find, (digest, int(time.time()))).fetchone():
        raise bad
    pw_hash = hash_password(clean_password(data), h.cfg.iterations)
    db.execute('BEGIN IMMEDIATE')
    try:
        user = db.execute(find, (digest, int(time.time()))).fetchone()      # again: another request may have used it
        if not user:
            raise bad
        set_password(db, user['id'], pw_hash)
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    h.server.request_backup()
    return 200, {'ok': True, 'email': user['email']}


def set_password(db, user_id, pw_hash):
    """Also logs out every device and cancels every reset link. Call it inside a transaction."""
    db.execute('UPDATE users SET password_hash = ? WHERE id = ?', (pw_hash, user_id))
    db.execute('DELETE FROM sessions WHERE user_id = ?', (user_id,))
    db.execute('DELETE FROM password_resets WHERE user_id = ?', (user_id,))


def r_account(h, db):
    user = h.current_user(db)
    prog = db.execute('SELECT updated_at, size FROM progress WHERE user_id = ?', (user['id'],)).fetchone()
    out = user_json(user)
    out['progress'] = {'updatedAt': prog['updated_at'], 'size': prog['size']} if prog else None
    return 200, {'user': out}


def r_get_progress(h, db):
    user = h.current_user(db)
    row = db.execute('SELECT data, updated_at FROM progress WHERE user_id = ?', (user['id'],)).fetchone()
    if not row:
        return 200, {'data': None, 'updatedAt': 0}
    return 200, {'data': json.loads(row['data']), 'updatedAt': row['updated_at']}


def r_put_progress(h, db):
    user = h.current_user(db)
    body = h.read_json()
    data = body.get('data')
    if not isinstance(data, dict):
        raise ApiError(400, '"data" must be an object.')
    keys = data.get('keys')
    if keys is not None:
        if not isinstance(keys, dict):
            raise ApiError(400, '"data.keys" must be an object.')
        for k, v in keys.items():
            if not k.startswith('sat-app:') or k in EXCLUDED_SYNC_KEYS or k.startswith(EXCLUDED_SYNC_PREFIX):
                raise ApiError(400, 'Key %r is not synced.' % k[:80])
            if not isinstance(v, str):
                raise ApiError(400, 'Values in "data.keys" must be strings (raw localStorage values).')
    blob = json.dumps(data, separators=(',', ':'))
    base = body.get('baseUpdatedAt')
    db.execute('BEGIN IMMEDIATE')
    try:
        row = db.execute('SELECT updated_at FROM progress WHERE user_id = ?', (user['id'],)).fetchone()
        current = row['updated_at'] if row else 0
        if base is not None and int(base or 0) != current:
            raise ApiError(409, 'Progress changed on another device; sync again.', code='stale')
        updated = max(now_ms(), current + 1)
        db.execute('INSERT INTO progress (user_id, data, updated_at, size) VALUES (?,?,?,?) '
                   'ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, size = excluded.size',
                   (user['id'], blob, updated, len(blob)))
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return 200, {'ok': True, 'updatedAt': updated, 'size': len(blob)}


def r_delete_account(h, db):
    user = h.current_user(db)
    data = h.read_json()
    # Counted per login session: whoever holds a stolen one can't use up the owner's tries. A right guess ends the account.
    h.rate('delete', user['token_hash'], h.cfg.rate_login)
    if not verify_password(str(data.get('password') or '')[:MAX_PASSWORD], user['password_hash']):
        raise ApiError(403, 'Password is incorrect.', code='bad_credentials')
    db.execute('BEGIN IMMEDIATE')
    try:
        # Their reports, plus logged-out ones carrying the same (already normalised) address.
        db.execute('DELETE FROM reports WHERE user_id = ? OR (user_id IS NULL AND email = ?)', (user['id'], user['email']))
        db.execute('DELETE FROM users WHERE id = ?', (user['id'],))   # cascades to sessions + progress
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return 200, {'ok': True}


def _text(v, n):
    return str(v)[:n] if v not in (None, '') else None


def r_report(h, db):
    data = h.read_json()
    reason = str(data.get('reason') or '')
    if reason not in REPORT_REASONS:
        raise ApiError(400, 'Pick a reason.', code='bad_reason')
    message = str(data.get('message') or '').strip()[:4000]
    email = str(data.get('email') or '').strip().lower()
    if email and not EMAIL_RE.match(email):
        raise ApiError(400, 'That email address doesn\'t look right. Leave it blank if you prefer.', code='bad_email')
    if reason == 'other' and not message and not data.get('questionId'):
        raise ApiError(400, 'Tell us what went wrong.', code='empty')
    user = h.current_user(db, required=False)
    session = user['token_hash'] if user else None
    client_id = _text(data.get('clientId'), 64)
    cur = db.execute(
        'INSERT OR IGNORE INTO reports (client_id, created_at, question_id, skill, section, reason, message, email, '
        # user_id is read as the row is written: an account deleted a moment ago has no session left.
        'user_id, app_version, user_agent) VALUES (?,?,?,?,?,?,?,?,(SELECT user_id FROM sessions WHERE token_hash = ?),?,?)',
        (client_id, int(time.time()), _text(data.get('questionId'), 80), _text(data.get('skill'), 80),
         _text(data.get('section'), 20), reason, message, email or None, session,
         _text(data.get('appVersion'), 20), _text(h.headers.get('User-Agent'), 300)))
    if cur.rowcount == 0 and client_id:
        row = db.execute('SELECT id FROM reports WHERE client_id = ?', (client_id,)).fetchone()
        return 200, {'ok': True, 'id': row['id'], 'duplicate': True}
    return 201, {'ok': True, 'id': cur.lastrowid}


def report_rows(db, status='open', limit=200):
    q = 'SELECT r.*, u.email AS account_email FROM reports r LEFT JOIN users u ON u.id = r.user_id'
    args = []
    if status != 'all':
        q += ' WHERE r.status = ?'
        args.append(status)
    q += ' ORDER BY r.created_at DESC, r.id DESC LIMIT ?'
    args.append(limit)
    out = []
    for r in db.execute(q, args):
        out.append({'id': r['id'], 'createdAt': r['created_at'] * 1000, 'questionId': r['question_id'],
                    'skill': r['skill'], 'section': r['section'], 'reason': r['reason'], 'message': r['message'],
                    'email': r['email'] or r['account_email'], 'appVersion': r['app_version'],
                    'userAgent': r['user_agent'], 'status': r['status']})
    return out


def r_admin_reports(h, db):
    token = h.bearer()
    if not h.cfg.admin_token:
        raise ApiError(404, 'Admin API is off. Set ADMIN_TOKEN to enable it.')
    if not token or not hmac.compare_digest(token.encode(), h.cfg.admin_token.encode()):
        h.rate('admin', rate_key(h.client_ip()), (20, 300))
        raise ApiError(401, 'Bad admin token.')
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(h.path).query)
    status = (qs.get('status') or ['open'])[0]
    try:
        limit = max(1, min(1000, int((qs.get('limit') or ['200'])[0])))
    except ValueError:
        limit = 200
    rows = report_rows(db, status, limit)
    return 200, {'reports': rows, 'count': len(rows)}


ROUTES = {
    ('GET', '/api/health'): r_health,
    ('POST', '/api/signup'): r_signup,
    ('POST', '/api/login'): r_login,
    ('POST', '/api/logout'): r_logout,
    ('POST', '/api/password/forgot'): r_forgot,
    ('POST', '/api/password/reset'): r_reset,
    ('GET', '/api/account'): r_account,
    ('DELETE', '/api/account'): r_delete_account,
    ('GET', '/api/progress'): r_get_progress,
    ('PUT', '/api/progress'): r_put_progress,
    ('POST', '/api/report'): r_report,
    ('GET', '/api/admin/reports'): r_admin_reports,
}
# Routes that read a body -> the limit per address checked before that: (bucket, Config attribute).
BODY_ROUTES = {
    r_signup: ('signup', 'rate_signup'),
    r_login: ('login-ip', 'rate_login'),
    r_report: ('report', 'rate_report'),
    r_forgot: ('forgot-ip', 'rate_forgot'),
    r_reset: ('reset', 'rate_login'),
    r_logout: None,
    r_delete_account: None,
    r_put_progress: None,
}


# ---------------------------------------------------------------- server

class Connection:
    def __init__(self):
        self.address = None         # rate_key() of the visitor, once the headers are in
        self.working = False        # its request is in and being carried out
        self.idle = False           # its last request is finished, and the next one isn't in
        self.since = time.monotonic()
        self.dropped = False


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = MAX_CONNECTIONS

    def __init__(self, cfg):
        self.cfg = cfg
        self.store = Store(cfg.db_path)
        self.limiter = RateLimiter()
        self.mailer = None
        self.open = {}                  # socket -> Connection
        self.changed = threading.Condition()
        self.login_backups = None       # server_close() also runs when the port is taken
        static_dir = cfg.static_dir

        class BoundHandler(Handler):
            def __init__(self, *a, **kw):
                http.server.SimpleHTTPRequestHandler.__init__(self, *a, directory=static_dir, **kw)

        super().__init__((cfg.host, cfg.port), BoundHandler)
        if cfg.mail_on:
            self.mailer = ResetMailer(cfg, self.store)
        if cfg.login_backups:
            self.login_backups = LoginBackups(cfg.db_path)

    # At most MAX_CONNECTIONS at once. When full, a new one takes the place of one that is waiting for its visitor
    # (unfinished, idle or slow to read the answer), so nobody can lock others out by holding connections open.
    def process_request(self, request, client_address):
        with self.changed:
            if len(self.open) >= MAX_CONNECTIONS:
                self.drop_one()
                if not self.changed.wait_for(lambda: len(self.open) < MAX_CONNECTIONS, 1):
                    super().shutdown_request(request)
                    return
            self.open[request] = Connection()
        super().process_request(request, client_address)

    def drop_one(self):
        """An idle connection if there is one, else one of the address that holds the most; the longest-waiting first.
        Call with the lock held."""
        waiting = [(sock, c) for sock, c in self.open.items() if not c.working and not c.dropped]
        if waiting:
            held = Counter(c.address for _, c in waiting)
            if held[None] <= MAX_CONNECTIONS // 2:
                held[None] = 1      # nothing received yet: different visitors, unless there are very many
            sock, c = max(waiting, key=lambda w: (w[1].idle, held[w[1].address], -w[1].since))
            c.dropped = True
            log('Full: dropped a waiting connection from %s' % (c.address or 'an unknown address'))
            try:
                sock.shutdown(socket.SHUT_RDWR)     # wakes its thread, which closes it
            except OSError:
                pass

    def track(self, sock, address=None, working=False, idle=False):
        with self.changed:
            c = self.open[sock]
            if c.dropped:
                raise ConnectionAbortedError('dropped to make room')
            c.address, c.working, c.idle, c.since = address, working, idle, time.monotonic()

    def shutdown_request(self, request):
        with self.changed:
            self.open.pop(request, None)
            self.changed.notify()
        super().shutdown_request(request)

    def service_actions(self):      # about twice a second
        super().service_actions()
        rotate_log(self.cfg.log_file)

    def request_backup(self):
        """After a login, signup or logout is committed. Returns at once."""
        if self.login_backups:
            self.login_backups.request()

    def server_close(self):
        super().server_close()
        if self.login_backups:
            self.login_backups.stop()


def make_server(cfg=None, **kw):
    for ext, t in EXTRA_TYPES.items():
        mimetypes.add_type(t.split(';')[0], ext)
    return Server(cfg or Config(**kw))


# ---------------------------------------------------------------- CLI

def cmd_serve(cfg):
    if not os.path.isfile(os.path.join(cfg.static_dir, 'index.html')):
        sys.exit('No index.html in %s (set STATIC_DIR or --static).' % cfg.static_dir)
    rotate_log(cfg.log_file)        # here too, for a server that keeps failing to start
    srv = make_server(cfg)
    host, port = srv.server_address[:2]
    print('%s %s serving %s on http://%s:%d/' % (APP_NAME, VERSION, cfg.static_dir, host, port), flush=True)
    print('  database: %s' % cfg.db_path, flush=True)
    print('  allowed origins: %s' % (', '.join(sorted(cfg.allowed_origins)) or '(same origin only)'), flush=True)
    print('  login backups: %s' % ('on' if cfg.login_backups else 'off'), flush=True)
    print('  password reset emails: %s' % ('on' if cfg.mail_on else 'off (set RESEND_API_KEY, MAIL_FROM and APP_URL)'), flush=True)
    print('  admin API: %s' % ('on' if cfg.admin_token else 'off (set ADMIN_TOKEN)'), flush=True)
    signal.signal(signal.SIGTERM, signal.default_int_handler)    # launchd's stop signal: same clean exit as Ctrl-C
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


def cmd_reports(cfg, args):
    store = Store(cfg.db_path)
    with store.connect() as db:
        rows = report_rows(db, 'all' if args.all else 'open', args.limit)
    if args.json:
        print(json.dumps(rows, indent=2))
        return
    if not rows:
        print('No %sreports.' % ('' if args.all else 'open '))
        return
    for r in rows:
        when = time.strftime('%Y-%m-%d %H:%M', time.localtime(r['createdAt'] / 1000))
        print('#%-5d %s  [%s] %-12s %s%s' % (r['id'], when, r['status'], r['reason'],
                                              r['questionId'] or '(no question)',
                                              ('  <' + r['email'] + '>') if r['email'] else ''))
        if r['skill'] or r['section']:
            print('       %s / %s' % (r['section'] or '-', r['skill'] or '-'))
        if r['message']:
            for line in r['message'].splitlines():
                print('       ' + line)
    print('\n%d report(s). Mark one done with: python3 server/app.py resolve <id>' % len(rows))


def cmd_resolve(cfg, args):
    store = Store(cfg.db_path)
    with store.connect() as db:
        cur = db.execute('UPDATE reports SET status = ? WHERE id = ?', ('open' if args.reopen else 'resolved', args.id))
    if not cur.rowcount:
        sys.exit('No report #%d.' % args.id)
    print('Report #%d %s.' % (args.id, 'reopened' if args.reopen else 'resolved'))


def cmd_reset_password(cfg, args):
    store = Store(cfg.db_path)
    email = args.email.strip().lower()
    with store.connect() as db:
        row = db.execute('SELECT id FROM users WHERE email = ?', (email,)).fetchone()
        if not row:
            sys.exit('No account for %s.' % email)
        if args.password_stdin:
            pw = sys.stdin.readline().rstrip('\n')
        else:
            pw = getpass.getpass('New password for %s: ' % email)
            if pw != getpass.getpass('Repeat: '):
                sys.exit('Passwords did not match.')
        if len(pw) < MIN_PASSWORD:
            sys.exit('Use at least %d characters.' % MIN_PASSWORD)
        pw_hash = hash_password(pw, cfg.iterations)
        db.execute('BEGIN IMMEDIATE')
        try:
            set_password(db, row['id'], pw_hash)
            db.execute('COMMIT')
        except BaseException:
            db.execute('ROLLBACK')
            raise
    print('Password for %s changed; all their devices are logged out.' % email)


def _set_entitlements(cfg, email, change):
    store = Store(cfg.db_path)
    email = email.strip().lower()
    with store.connect() as db:
        row = db.execute('SELECT id, entitlements FROM users WHERE email = ?', (email,)).fetchone()
        if not row:
            sys.exit('No account for %s.' % email)
        ent = change(entitlements_of(row['entitlements']))
        db.execute('UPDATE users SET entitlements = ? WHERE id = ?', (json.dumps(ent), row['id']))
    return email, ent


def cmd_grant_pass(cfg, args):
    try:
        until = clean_pass_date(args.until)
    except ValueError as e:
        sys.exit('Bad date %r: %s.' % (args.until, e))
    email, ent = _set_entitlements(cfg, args.email, lambda e: with_pass(e, until, args.order))
    print('%s has a Test-Date Pass through the end of %s (order %s). The app picks it up at their next '
          'login, or when they open the app or the Account page while logged in.' % (email, until, ent['pass']['orderId']))
    if datetime.date.fromisoformat(until) > datetime.date.today() + datetime.timedelta(days=275):
        print('Note: that is more than 9 months away.')


def cmd_revoke_pass(cfg, args):
    email, _ = _set_entitlements(cfg, args.email, without_pass)
    print('%s is back on the free plan (pass removed).' % email)


def cmd_early_access(cfg, args):
    on = args.state == 'on'
    email, _ = _set_entitlements(cfg, args.email, lambda e: {**e, 'earlyAccess': on})
    print('Early access for %s is %s.' % (email, 'on (no pass reminders)' if on else 'off'))


def cmd_backup(cfg, args):
    try:
        if args.daily:
            dest = auto_backup(cfg.db_path, 'daily')
        else:
            dest = os.path.expanduser(args.dest)
            os.makedirs(os.path.dirname(os.path.abspath(dest)), exist_ok=True)
            copy_database(cfg.db_path, dest)
    except (BackupError, sqlite3.Error, OSError) as e:
        sys.exit(log_line('Backup failed: %s' % e))
    print(log_line('Backed up %s -> %s' % (cfg.db_path, dest)), flush=True)
    if args.daily:
        offsite.backup_finished(dest, 'daily')


EXPORT_FORMAT = 'daybreak-export'


def _ent(raw):
    try:
        return json.loads(raw or '{}')
    except ValueError:
        return {}


def export_data(db):
    """Everything except login sessions, in the format documented in server/API.md."""
    users = [{'id': r['id'], 'email': r['email'], 'password_hash': r['password_hash'],
              'created_at': r['created_at'], 'last_login_at': r['last_login_at'],
              'entitlements': _ent(r['entitlements'])}
             for r in db.execute('SELECT * FROM users ORDER BY id')]
    progress = [{'user_id': r['user_id'], 'data': json.loads(r['data']), 'updated_at': r['updated_at']}
                for r in db.execute('SELECT * FROM progress ORDER BY user_id')]
    reports = [{k: r[k] for k in ('id', 'client_id', 'created_at', 'question_id', 'skill', 'section', 'reason',
                                  'message', 'email', 'user_id', 'app_version', 'user_agent', 'status')}
               for r in db.execute('SELECT * FROM reports ORDER BY id')]
    return {'format': EXPORT_FORMAT, 'version': 1, 'exported_at': now_ms(),
            'users': users, 'progress': progress, 'reports': reports}


def import_data(db, dump, replace=False):
    """Load an export. Users are matched by email (ids are remapped); existing users
    and their progress are kept unless replace=True wipes the database first."""
    if dump.get('format') != EXPORT_FORMAT or dump.get('version') != 1:
        raise ValueError('Not a daybreak-export version 1 file.')
    counts = {'users': 0, 'users_skipped': 0, 'progress': 0, 'reports': 0}
    db.execute('BEGIN IMMEDIATE')
    try:
        if replace:
            for t in ('sessions', 'password_resets', 'progress', 'reports', 'users'):
                db.execute('DELETE FROM ' + t)
        idmap = {}
        for u in dump.get('users', []):
            email = str(u['email']).strip().lower()
            if not str(u.get('password_hash', '')).startswith('pbkdf2_sha256$'):
                raise ValueError('User %s has an unsupported password hash.' % email)
            row = db.execute('SELECT id FROM users WHERE email = ?', (email,)).fetchone()
            if row:
                idmap[u['id']] = None          # keep the existing account untouched
                counts['users_skipped'] += 1
                continue
            cur = db.execute('INSERT INTO users (email, password_hash, created_at, last_login_at, entitlements) '
                             'VALUES (?,?,?,?,?)', (email, u['password_hash'], int(u.get('created_at') or time.time()),
                                                    u.get('last_login_at'), json.dumps(u.get('entitlements') or {})))
            idmap[u['id']] = cur.lastrowid
            counts['users'] += 1
        for p in dump.get('progress', []):
            uid = idmap.get(p['user_id'])
            if not uid:
                continue
            blob = json.dumps(p['data'], separators=(',', ':'))
            db.execute('INSERT OR REPLACE INTO progress (user_id, data, updated_at, size) VALUES (?,?,?,?)',
                       (uid, blob, int(p['updated_at']), len(blob)))
            counts['progress'] += 1
        for r in dump.get('reports', []):
            cur = db.execute(
                'INSERT OR IGNORE INTO reports (client_id, created_at, question_id, skill, section, reason, message, '
                'email, user_id, app_version, user_agent, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                (r.get('client_id'), int(r['created_at']), r.get('question_id'), r.get('skill'), r.get('section'),
                 r['reason'], r.get('message') or '', r.get('email'), idmap.get(r.get('user_id')),
                 r.get('app_version'), r.get('user_agent'), r.get('status') or 'open'))
            counts['reports'] += cur.rowcount
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return counts


def cmd_export(cfg, args):
    store = Store(cfg.db_path)
    with store.connect() as db:
        dump = export_data(db)
    out = os.path.expanduser(args.file)
    fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)   # contains password hashes
    with os.fdopen(fd, 'w', encoding='utf-8') as fh:
        json.dump(dump, fh, indent=1)
    print('Exported %d users, %d progress blobs, %d reports -> %s'
          % (len(dump['users']), len(dump['progress']), len(dump['reports']), out))


def cmd_import(cfg, args):
    with open(os.path.expanduser(args.file), encoding='utf-8') as fh:
        dump = json.load(fh)
    store = Store(cfg.db_path)
    with store.connect() as db:
        try:
            c = import_data(db, dump, replace=args.replace)
        except ValueError as e:
            sys.exit(str(e))
    print('Imported %(users)d users (%(users_skipped)d already existed, kept), %(progress)d progress blobs, '
          '%(reports)d reports.' % c)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    p = argparse.ArgumentParser(prog='app.py', description='Daybreak server and admin CLI.')
    p.add_argument('--host', help='bind address (env HOST, default 127.0.0.1)')
    p.add_argument('--port', type=int, help='port (env PORT, default 8765)')
    p.add_argument('--db', dest='db_path', help='SQLite file (env DB_PATH)')
    p.add_argument('--static', dest='static_dir', help='directory to serve (env STATIC_DIR, default ../www)')
    p.add_argument('--allowed-origins', help='comma-separated CORS origins (env ALLOWED_ORIGINS)')
    p.add_argument('--env-file', help='KEY=VALUE file loaded before reading env (env DAYBREAK_ENV_FILE)')
    sub = p.add_subparsers(dest='cmd')
    sub.add_parser('serve', help='run the web server (default)')
    rp = sub.add_parser('reports', help='list error reports')
    rp.add_argument('--all', action='store_true', help='include resolved reports')
    rp.add_argument('--limit', type=int, default=200)
    rp.add_argument('--json', action='store_true')
    rs = sub.add_parser('resolve', help='mark a report resolved')
    rs.add_argument('id', type=int)
    rs.add_argument('--reopen', action='store_true')
    pw = sub.add_parser('reset-password', help='set a new password for an account')
    pw.add_argument('email')
    pw.add_argument('--password-stdin', action='store_true', help='read the new password from stdin')
    gp = sub.add_parser('grant-pass', help='give an account a Test-Date Pass (testing, or a manual sale)')
    gp.add_argument('email')
    gp.add_argument('until', help='last day of the pass, YYYY-MM-DD (the test date)')
    gp.add_argument('--order', help='order id to store (default manual-<date>)')
    rv = sub.add_parser('revoke-pass', help='remove an account\'s pass (refund, chargeback)')
    rv.add_argument('email')
    ea = sub.add_parser('early-access', help='turn early access on or off for an account')
    ea.add_argument('email')
    ea.add_argument('state', choices=['on', 'off'])
    bk = sub.add_parser('backup', help='write a consistent copy of the database')
    bk.add_argument('dest', nargs='?')
    bk.add_argument('--daily', action='store_true',
                    help='write to backups/ next to the database and keep the newest %d' % BACKUP_KEEP['daily'])
    ex = sub.add_parser('export', help='dump users, progress and reports to JSON (see API.md)')
    ex.add_argument('file')
    im = sub.add_parser('import', help='load a JSON export (users matched by email)')
    im.add_argument('file')
    im.add_argument('--replace', action='store_true', help='wipe this database first')
    args = p.parse_args(argv)
    if args.cmd == 'backup' and bool(args.dest) == args.daily:
        bk.error('give a destination file or --daily, not both')

    load_env_file(args.env_file or os.environ.get('DAYBREAK_ENV_FILE'))
    cfg = Config(host=args.host, port=args.port, db_path=args.db_path, static_dir=args.static_dir,
                 allowed_origins=args.allowed_origins)
    cmd = args.cmd or 'serve'
    if cmd == 'serve':
        cmd_serve(cfg)
    elif cmd == 'reports':
        cmd_reports(cfg, args)
    elif cmd == 'resolve':
        cmd_resolve(cfg, args)
    elif cmd == 'reset-password':
        cmd_reset_password(cfg, args)
    elif cmd == 'grant-pass':
        cmd_grant_pass(cfg, args)
    elif cmd == 'revoke-pass':
        cmd_revoke_pass(cfg, args)
    elif cmd == 'early-access':
        cmd_early_access(cfg, args)
    elif cmd == 'backup':
        cmd_backup(cfg, args)
    elif cmd == 'export':
        cmd_export(cfg, args)
    elif cmd == 'import':
        cmd_import(cfg, args)


if __name__ == '__main__':
    main()
