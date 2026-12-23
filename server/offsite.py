#!/usr/bin/env python3
"""Off-Mac copies of Daybreak's backups: compressed, encrypted here, then stored in a private Cloudflare R2 bucket.

    python3 server/offsite.py setup                          (on the Mac: bash deploy/mac-install.sh offsite)
    python3 server/offsite.py status
    python3 server/offsite.py list
    python3 server/offsite.py restore <object> <destination>

`list` and `restore` work on any Mac or Linux computer with Python 3.9+ and openssl; without the Mac's
settings they ask for them. Standard library only. Nothing here deletes anything in the bucket: rules on
the bucket expire old copies.

A copy is `openssl enc` output (AES-256-CBC) of the gzipped database, then an 8-byte marker, a 32-byte random
salt and the HMAC-SHA256 of everything before it. The AES passphrase and the HMAC key are derived from the
recovery key, that salt and the copy's name in the bucket. So both, and the IV openssl derives, are new for
every copy, and a copy that was renamed doesn't open.
"""

import argparse
import base64
import binascii
import contextlib
import datetime
import email.utils
import getpass
import glob
import gzip
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import zlib
from xml.etree import ElementTree

DATA_DIR = '/Library/Application Support/Daybreak'
OPENSSL = '/usr/bin/openssl' if os.path.exists('/usr/bin/openssl') else 'openssl'
RETRY_WAITS = (30, 120, 600)     # seconds before each new try
LOGIN_EVERY = 15 * 60            # seconds between the starts of login uploads
RESERVE = 5 * 1024 ** 3          # bytes that uploads and restores must leave free on the disk
MAX_UPLOAD = 4900 * 1024 ** 2    # R2 takes just under 5 GiB in one request
DAILY_LATE = 48 * 3600           # seconds after which the newest daily copy is a warning
CHUNK = 1 << 16
NO_ROOM = 'not enough free disk space (it must leave %d GB free)'
MAGIC = b'DBOFF01\n'
TRAILER = len(MAGIC) + 32 + 32
OBJECT = re.compile(r'(daily|login)/[0-9]{8}-[0-9]{6}Z\.enc')
SETTINGS = {'bucket': '[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', 'account_id': '[0-9a-f]{32}',
            'access_key_id': '[!-~]{16,200}', 'secret_access_key': '[!-~]{16,200}'}


class OffsiteError(Exception):
    """Its text is shown and logged: one line, no keys, no personal data."""
    def __init__(self, text, retry=False):
        super().__init__(text)
        self.retry = retry


def reason(e):
    """Why something failed, without repeating any value it was working on."""
    if isinstance(e, OffsiteError):
        return str(e)
    if isinstance(e, ssl.SSLCertVerificationError):
        return "the server's certificate couldn't be verified (is this computer's date right?)"
    if isinstance(e, socket.timeout):
        return 'timed out'
    return (isinstance(e, OSError) and e.strerror) or type(e).__name__


# ---------------------------------------------------------------- files

def save_private(path, text):
    """Replace a file in one step, readable only by its owner."""
    fd = os.open(path + '.new', os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
    with open(fd, 'w') as f:
        f.write(text)
        f.flush()
        os.fsync(fd)
    os.replace(path + '.new', path)


def load_settings(folder):
    """The saved R2 settings, or None if there are none."""
    try:
        with open(os.path.join(folder, 'settings.json')) as f:
            r2 = json.load(f)
        if all(re.fullmatch(pattern, r2[name]) for name, pattern in SETTINGS.items()):
            return r2
    except FileNotFoundError:
        return None
    except PermissionError:
        raise OffsiteError("can't read the settings in %s: run this as root or _daybreak" % folder)
    except (ValueError, KeyError, TypeError):
        pass
    raise OffsiteError('the saved R2 settings are damaged; run mac-install.sh offsite again')


def load_status(folder):
    try:
        with open(os.path.join(folder, 'status.json')) as f:
            status = json.load(f)
        return status if isinstance(status, dict) else {}
    except (OSError, ValueError):
        return {}


def configured(folder):
    return os.path.isfile(os.path.join(folder, 'settings.json'))


def write(out, chunk):
    """For files of unknown size: stops before the disk is nearly full."""
    if shutil.disk_usage(out.fileno()).free < len(chunk) + RESERVE:
        raise OffsiteError(NO_ROOM % (RESERVE // 1024 ** 3))
    out.write(chunk)


# ---------------------------------------------------------------- encryption

def new_key():
    """280 random bits as 14 groups of 4 letters and digits."""
    text = base64.b32encode(secrets.token_bytes(35)).decode()
    return '-'.join(text[i:i + 4] for i in range(0, len(text), 4))


def parse_key(text):
    try:
        raw = base64.b32decode(re.sub(r'[\s-]', '', text).upper())
    except (binascii.Error, ValueError):
        raw = b''
    if len(raw) != 35:
        raise OffsiteError("that isn't a complete recovery key (14 groups of 4 letters and digits)")
    return raw


def derive(key, salt, name):
    """The AES passphrase and the HMAC key for one copy."""
    raw, context = parse_key(key), salt + name.encode()
    return (hmac.new(raw, b'daybreak offsite encrypt' + context, 'sha256').hexdigest(),
            hmac.new(raw, b'daybreak offsite authenticate' + context, 'sha256').digest())


@contextlib.contextmanager
def openssl(mode, passphrase, stdin, stdout):
    """Runs `openssl enc`. The passphrase goes through a pipe of its own: never arguments or environment."""
    read_end, write_end = os.pipe()
    with open(read_end, 'rb'):
        with open(write_end, 'wb') as f:
            f.write(passphrase.encode() + b'\n')
        command = [OPENSSL, 'enc', mode, '-aes-256-cbc', '-md', 'sha256', '-pbkdf2', '-iter', '10000',
                   '-pass', 'fd:%d' % read_end]
        try:
            p = subprocess.Popen(command, stdin=stdin, stdout=stdout, stderr=subprocess.DEVNULL,
                                 pass_fds=[read_end], env={'PATH': os.environ.get('PATH', os.defpath)})
        except OSError as e:
            raise OffsiteError("openssl didn't start (%s)" % reason(e))
    try:
        yield p
        if p.wait():
            raise OffsiteError('openssl failed')
    except BrokenPipeError:
        raise OffsiteError('openssl failed')
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        for pipe in (p.stdin, p.stdout):
            with contextlib.suppress(BrokenPipeError):
                if pipe:
                    pipe.close()


def packed(f):
    """The file's contents in gzip format, piece by piece."""
    z = zlib.compressobj(6, zlib.DEFLATED, 31)
    for chunk in iter(lambda: f.read(CHUNK), b''):
        yield z.compress(chunk)
    yield z.flush()


def encrypt(source, dest, key, name):
    """Write the encrypted copy of `source`, to be stored as `name`. Returns its SHA-256 and size.
    The compressed data goes straight to openssl, so nothing readable is left behind by a killed run."""
    salt = secrets.token_bytes(32)
    passphrase, mac_key = derive(key, salt, name)
    size = 0
    with open(os.open(dest, os.O_CREAT | os.O_TRUNC | os.O_RDWR, 0o600), 'w+b') as out:
        with open(source, 'rb') as f, openssl('-e', passphrase, subprocess.PIPE, out) as p:
            for piece in packed(f):
                p.stdin.write(piece)
                size += len(piece)
            p.stdin.close()
        # LibreSSL exits 0 even when the disk filled up, so check the length: 16 bytes of header, then padding.
        if os.path.getsize(dest) != 16 + (size // 16 + 1) * 16:
            raise OffsiteError('openssl wrote an incomplete file (is the disk full?)')
        mac, sha = hmac.new(mac_key, digestmod='sha256'), hashlib.sha256()
        out.seek(0)
        for chunk in iter(lambda: out.read(CHUNK), b''):
            mac.update(chunk)
            sha.update(chunk)
        mac.update(MAGIC + salt)
        trailer = MAGIC + salt + mac.digest()
        out.write(trailer)
        sha.update(trailer)
        return sha.hexdigest(), out.tell()


def decrypt(source, dest, key, name):
    """Check that `source` is the copy that was stored as `name`, and only then decrypt it. Shortens `source`."""
    with open(source, 'r+b') as f:
        size = f.seek(0, os.SEEK_END) - TRAILER
        f.seek(max(size, 0))
        trailer = f.read()
        if size <= 0 or not trailer.startswith(MAGIC):
            raise OffsiteError("this isn't a complete Daybreak copy: it was changed or cut off")
        salt, tag = trailer[-64:-32], trailer[-32:]
        passphrase, mac_key = derive(key, salt, name)
        mac, left = hmac.new(mac_key, digestmod='sha256'), size
        f.seek(0)
        while left:
            chunk = f.read(min(CHUNK, left))
            left -= len(chunk)
            mac.update(chunk)
        mac.update(MAGIC + salt)
        if not hmac.compare_digest(mac.digest(), tag):
            raise OffsiteError('wrong recovery key, or the copy was changed or renamed. Nothing was decrypted')
        f.truncate(size)
        os.lseek(f.fileno(), 0, os.SEEK_SET)
        try:
            with openssl('-d', passphrase, f, subprocess.PIPE) as p, \
                    open(os.open(dest, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
                z = gzip.GzipFile(fileobj=p.stdout)
                for chunk in iter(lambda: z.read(CHUNK), b''):
                    write(out, chunk)
        except (EOFError, zlib.error, gzip.BadGzipFile):
            raise OffsiteError("openssl couldn't decrypt the copy")


# ---------------------------------------------------------------- R2 (S3 API, AWS Signature Version 4)

def signature(method, path, query, headers, payload_sha, access_key, secret_key, region='auto'):
    """The Authorization header. `path` and `query` are already encoded, the query sorted."""
    stamp = headers['x-amz-date']
    scope = '%s/%s/s3/aws4_request' % (stamp[:8], region)
    lower = sorted((name.lower(), value.strip()) for name, value in headers.items())
    signed = ';'.join(name for name, _ in lower)
    canonical = '\n'.join([method, path, query] + ['%s:%s' % h for h in lower] + ['', signed, payload_sha])
    to_sign = '\n'.join(['AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = ('AWS4' + secret_key).encode()
    for part in scope.split('/') + [to_sign]:
        key = hmac.new(key, part.encode(), 'sha256').digest()
    return 'AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s' % (access_key, scope, signed, key.hex())


def connect(host):
    return http.client.HTTPSConnection(host, timeout=60, context=ssl.create_default_context(), blocksize=CHUNK)


def refusal(resp):
    # Only the error code: the rest of the answer can repeat the access key.
    code = re.search(rb'<Code>([A-Za-z0-9]{1,60})</Code>', resp.read(8192))
    code = code.group(1).decode() if code else ''
    if code == 'RequestTimeTooSkewed':
        try:
            slow = email.utils.parsedate_to_datetime(resp.headers['Date']).timestamp() - time.time()
            how = 'about %d minutes %s' % (round(abs(slow) / 60), 'slow' if slow > 0 else 'fast')
        except (TypeError, ValueError):
            how = 'wrong'
        return OffsiteError("this computer's clock is %s, so R2 refused the request (%s). Correct the clock" % (how, code))
    hint = {'NoSuchBucket': ': check the bucket name', 'NoSuchKey': ': no copy has that name'}.get(code, '')
    if resp.status in (401, 403):
        hint = ': check the access key, its secret and its permission on the bucket'
    return OffsiteError('R2 refused the request (HTTP %d %s)%s' % (resp.status, code, hint),
                        retry=resp.status >= 500 or resp.status in (408, 429))


def request(r2, method, key='', query='', body=None, size=0, sha=hashlib.sha256(b'').hexdigest(), out=None):
    """One signed request. Returns the answer, or writes it to the file `out`."""
    host = r2['account_id'] + '.r2.cloudflarestorage.com'
    path = '/' + r2['bucket'] + ('/' + key if key else '')
    headers = {'Host': host, 'x-amz-content-sha256': sha,
               'x-amz-date': time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}
    headers['Authorization'] = signature(method, path, query, headers, sha, r2['access_key_id'], r2['secret_access_key'])
    if body:
        headers['Content-Length'] = str(size)
    conn = None
    try:
        conn = connect(host)
        # A refused upload can be hung up on before it's all sent; the answer then still says why.
        with contextlib.suppress(BrokenPipeError, ConnectionResetError):
            conn.request(method, path + ('?' + query if query else ''), body, headers)
        resp = conn.getresponse()
        if resp.status != 200:
            raise refusal(resp)
        if out is None:
            return resp.read()
        got, length = 0, resp.headers.get('Content-Length')
        for chunk in iter(lambda: resp.read(CHUNK), b''):
            got += len(chunk)
            if max(got, int(length or 0)) > MAX_UPLOAD:
                raise OffsiteError('that file is too large to be a Daybreak copy')
            save(out, chunk)
        if str(got) != (length or str(got)):
            raise OffsiteError('the download was cut off; try again')
    except (OSError, http.client.HTTPException) as e:
        raise OffsiteError("couldn't reach R2 (%s)" % reason(e), retry=True)
    finally:
        if conn:
            conn.close()


def save(out, chunk):
    try:
        write(out, chunk)
    except OSError as e:
        raise OffsiteError("couldn't save the download (%s)" % reason(e))


def upload(r2, key, path, sha, size):
    with open(path, 'rb') as f:
        request(r2, 'PUT', key, body=f, size=size, sha=sha)


def list_objects(r2, prefix):
    """(name, bytes) of every object whose name starts with `prefix`."""
    found, token = [], None
    while True:
        query = [('list-type', '2'), ('prefix', prefix)] + ([('continuation-token', token)] if token else [])
        answer = request(r2, 'GET', query=urllib.parse.urlencode(sorted(query), quote_via=urllib.parse.quote, safe='~'))
        try:
            page = ElementTree.fromstring(answer)
            found += [(o.findtext('{*}Key'), int(o.findtext('{*}Size'))) for o in page.findall('{*}Contents')]
        except (ElementTree.ParseError, TypeError, ValueError):
            raise OffsiteError("R2's list of copies couldn't be read")
        token = page.findtext('{*}NextContinuationToken')
        if not token:
            return found


# ---------------------------------------------------------------- after each backup

def object_name(path, kind):
    """Only the kind and the backup's own UTC time."""
    return '%s/%s.enc' % (kind, time.strftime('%Y%m%d-%H%M%SZ', time.gmtime(os.path.getmtime(path))))


def made(name):
    """When the copy with this name was made, or None if it isn't a name we give."""
    if OBJECT.fullmatch(name):
        with contextlib.suppress(ValueError):
            when = datetime.datetime.strptime(name.split('/')[1], '%Y%m%d-%H%M%SZ.enc')
            return when.replace(tzinfo=datetime.timezone.utc).timestamp()


def is_recent(when):
    return -3600 < time.time() - when < DAILY_LATE      # a future date is as suspect as an old one


def ago(when):
    seconds = time.time() - when
    if seconds < -3600:
        return 'in the future'
    for size, unit in ((86400, 'day'), (3600, 'hour'), (60, 'minute')):
        n = int(max(seconds, 0) // size)
        if n or unit == 'minute':
            return '%d %s%s ago' % (n, unit, '' if n == 1 else 's')


def backup_finished(path, kind):
    """Call once for each finished, checked backup in <data folder>/backups/. Never raises; does nothing until
    R2 is set up. 'daily' uploads before returning (its job is a process of its own). 'login' returns at once:
    a thread uploads the latest one, at most every LOGIN_EVERY seconds."""
    try:
        folder = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(path))), 'offsite')
        if not configured(folder):
            return
        if kind == 'login':
            with _login_lock:
                if folder not in _login_copies:
                    _login_copies[folder] = LoginCopies(folder)
                _login_copies[folder].submit(path)
        else:
            send(folder, kind, lambda: path)
    except Exception as e:
        log_failure(kind, e)


def resume(db_path):
    """Call when the server starts: uploads a login backup that was still waiting when it stopped."""
    try:
        data = os.path.dirname(os.path.abspath(db_path))
        paths = glob.glob(os.path.join(glob.escape(data), 'backups', 'daybreak-login-*Z.sqlite3'))
        if paths and configured(os.path.join(data, 'offsite')):
            newest = max(paths)
            sent = load_status(os.path.join(data, 'offsite')).get('login', {}).get('object', '')
            if object_name(newest, 'login') > sent:
                backup_finished(newest, 'login')
    except Exception as e:
        log_failure('login', e)


def log_failure(kind, e):
    with contextlib.suppress(Exception):    # on a full disk the log can't be written either
        sys.stderr.write('%s Off-Mac copy failed (%s): %s. The next backup tries again.\n'
                         % (time.strftime('%Y-%m-%d %H:%M:%S'), kind, reason(e)))


def send(folder, kind, take):
    """Encrypt and upload one backup; `take()` picks it once no other upload is running. Logs a failure."""
    import fcntl
    try:
        with open(os.open(os.path.join(folder, 'lock'), os.O_CREAT | os.O_WRONLY, 0o600), 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)         # the daily job and the server are separate processes
            status = load_status(folder)
            failures = status.setdefault('failures', {})
            try:
                if kind == 'login':
                    status['login_started'] = time.time()
                    save_private(os.path.join(folder, 'status.json'), json.dumps(status))
                name, size = send_file(folder, kind, take())
                status[kind] = {'object': name, 'bytes': size, 'time': time.time()}
                failures.pop(kind, None)
            except Exception as e:
                failures[kind] = {'time': time.time(), 'reason': reason(e)}
                raise
            finally:
                save_private(os.path.join(folder, 'status.json'), json.dumps(status))
    except Exception as e:
        log_failure(kind, e)


def send_file(folder, kind, path):
    r2 = load_settings(folder)
    with open(os.path.join(folder, 'recovery-key')) as f:
        key = f.read()
    # Fixed name: whatever a killed run leaves behind is overwritten by the next one.
    encrypted = os.path.join(folder, 'upload')
    try:
        if shutil.disk_usage(folder).free < os.path.getsize(path) + RESERVE:
            raise OffsiteError(NO_ROOM % (RESERVE // 1024 ** 3))
        name = object_name(path, kind)
        sha, size = encrypt(path, encrypted, key, name)
        if size > MAX_UPLOAD:
            raise OffsiteError('the compressed backup is over the 4.9 GB that fits in one upload')
        for wait in RETRY_WAITS + (None,):
            try:
                upload(r2, name, encrypted, sha, size)
                return name, size
            except OffsiteError as e:
                if wait is None or not e.retry:
                    raise
            time.sleep(wait)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.remove(encrypted)


def login_wait(folder):
    """Seconds until the next login upload may start. Kept on disk, so restarting the server doesn't reset it."""
    since = time.time() - load_status(folder).get('login_started', 0)
    return max(0, min(LOGIN_EVERY, LOGIN_EVERY - since))      # min: the clock may have been set back


class LoginCopies(threading.Thread):
    """Uploads the latest login backup, then waits out the interval before the next one."""
    def __init__(self, folder):
        super().__init__(name='offsite-login', daemon=True)
        self.folder = folder
        self.path = None
        self.changed = threading.Condition()
        self.start()

    def submit(self, path):
        with self.changed:
            self.path = path
            self.changed.notify()

    def take(self):
        with self.changed:
            path, self.path = self.path, None
            return path

    def run(self):
        while True:
            with self.changed:
                while not self.path:
                    self.changed.wait()
            time.sleep(login_wait(self.folder))
            send(self.folder, 'login', self.take)


_login_lock = threading.Lock()
_login_copies = {}


# ---------------------------------------------------------------- commands

def ask_settings():
    r2 = {}
    for name, label in (('bucket', 'Bucket name'), ('account_id', 'Account ID'), ('access_key_id', 'Access key ID'),
                        ('secret_access_key', 'Secret access key (hidden)')):
        r2[name] = (getpass.getpass if name == 'secret_access_key' else input)(label + ': ').strip()
        if not re.fullmatch(SETTINGS[name], r2[name]):
            raise OffsiteError("that doesn't look like the %s from Cloudflare. Nothing changed"
                               % label.replace(' (hidden)', '').lower())
    return r2


def show_key(key):
    """Returns only once the owner has given the key back."""
    print('\nYour recovery key, shown only this once:\n\n    %s\n\n'
          'Save it in your password manager now. If this Mac is lost, the copies can only be opened with\n'
          'this key: without it they are useless, and nobody can recover it.\n' % key, flush=True)
    for _ in range(3):
        back = getpass.getpass('Copy it back from your password manager (hidden): ')
        with contextlib.suppress(OffsiteError):
            if parse_key(back) == parse_key(key):
                return
        print("That isn't the key above.")
    raise OffsiteError("the key wasn't confirmed, so it was thrown away. The next run shows a new one")


def check_round_trip(folder, r2, key):
    """Upload, find, download, decrypt and compare a small random file."""
    with tempfile.TemporaryDirectory(prefix='check-', dir=folder) as tmp:
        sample, encrypted, back, opened = (os.path.join(tmp, n) for n in ('sample', 'encrypted', 'back', 'opened'))
        with open(sample, 'wb') as f:
            f.write(secrets.token_bytes(200000))
        sha, size = encrypt(sample, encrypted, key, 'check/setup.enc')
        upload(r2, 'check/setup.enc', encrypted, sha, size)
        if ('check/setup.enc', size) not in list_objects(r2, 'check/'):
            raise OffsiteError("the test copy was uploaded but isn't in the bucket's list")
        with open(back, 'wb') as f:
            request(r2, 'GET', 'check/setup.enc', out=f)
        decrypt(back, opened, key, 'check/setup.enc')
        with open(sample, 'rb') as a, open(opened, 'rb') as b:
            if a.read() != b.read():
                raise OffsiteError('the test copy came back different')


def cmd_setup(folder):
    r2 = ask_settings()
    os.makedirs(folder, 0o700, exist_ok=True)
    key_file = os.path.join(folder, 'recovery-key')
    if os.path.lexists(key_file):
        with open(key_file) as f:
            key = f.read().strip()
        parse_key(key)
        print('Keeping the existing recovery key.')
    else:
        key = new_key()
        show_key(key)
        save_private(key_file, key + '\n')     # only now: a saved key is one the owner is known to have
    print('Checking: upload, download, decrypt, compare...', flush=True)
    check_round_trip(folder, r2, key)
    save_private(os.path.join(folder, 'settings.json'), json.dumps(r2))
    print('It works. Off-Mac copies are on, starting with the next backup.')


def kb(size):
    return '{:,} KB'.format(-(-size // 1000))


def cmd_status(folder):
    r2 = load_settings(folder)
    if not r2:
        print('Off-Mac copies are not set up.')
        return
    status = load_status(folder)
    for kind, failure in sorted(status.get('failures', {}).items()):
        print('The latest %s upload failed %s: %s' % (kind, ago(failure['time']), failure['reason']))
    for kind in ('daily', 'login'):
        name, size = max((c for c in list_objects(r2, kind + '/') if made(c[0])), default=('', 0))
        print('Newest %s copy in R2: %s' % (kind, '%s (%s, %s)' % (name, ago(made(name)), kb(size)) if name else 'none'))
        if kind == 'daily' and not (name and is_recent(made(name))):
            print('WARNING: no daily copy from the last 48 hours.')
        sent = status.get(kind, {}).get('object', '')
        if name != sent and sent:
            print("WARNING: that isn't the last one this Mac uploaded (%s)." % sent)


def cmd_list(folder):
    r2 = load_settings(folder) or ask_settings()
    for name, size in list_objects(r2, 'daily/') + list_objects(r2, 'login/'):
        if made(name):
            print('%s  %s' % (name, kb(size)))


def check_database(path):
    try:
        db = sqlite3.connect('file:%s?mode=ro&immutable=1' % urllib.parse.quote(path), uri=True)
        try:
            ok = db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
        finally:
            db.close()
    except sqlite3.Error:
        ok = False
    if not ok:
        raise OffsiteError("the copy opened, but failed SQLite's integrity check. Try another one")


def cmd_restore(folder, name, dest):
    dest = os.path.abspath(os.path.expanduser(dest))
    if not made(name):
        raise OffsiteError('give a name exactly as `list` shows it')
    if os.path.lexists(dest):
        raise OffsiteError('the destination already exists; choose a new name')
    if not os.path.isdir(os.path.dirname(dest)):
        raise OffsiteError("the destination's folder doesn't exist")
    r2 = load_settings(folder) or ask_settings()
    key = getpass.getpass('Recovery key (hidden): ')
    parse_key(key)
    with tempfile.TemporaryDirectory(prefix='.daybreak-restore-', dir=os.path.dirname(dest)) as tmp:
        encrypted, opened = os.path.join(tmp, 'encrypted'), os.path.join(tmp, 'opened')
        with open(encrypted, 'wb') as f:
            request(r2, 'GET', name, out=f)
        decrypt(encrypted, opened, key, name)
        # The key vouches for this date. The bucket's list can't be trusted to show every copy.
        print('This copy was made %s UTC, %s.' % (
            time.strftime('%Y-%m-%d %H:%M', time.gmtime(made(name))), ago(made(name))), flush=True)
        if not is_recent(made(name)):
            print('WARNING: not from the last 48 hours. If newer copies should exist, find out why before you use it.')
        check_database(opened)
        try:
            os.close(os.open(dest, os.O_CREAT | os.O_EXCL, 0o600))      # claim the name, then fill it in one step
        except FileExistsError:
            raise OffsiteError('the destination already exists; choose a new name')
        os.replace(opened, dest)
    print("Restored %s. It passed SQLite's integrity check." % dest)


def main(argv=None):
    p = argparse.ArgumentParser(description="Off-Mac copies of Daybreak's backups")
    p.add_argument('--data', default=DATA_DIR, help='data folder (default: %(default)s)')
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('setup', help='save the R2 settings, make the recovery key and test both')
    sub.add_parser('status', help='show the last successful uploads')
    sub.add_parser('list', help='list the copies in the bucket')
    r = sub.add_parser('restore', help='download, check and decrypt one copy')
    r.add_argument('object')
    r.add_argument('destination')
    args = p.parse_args(argv)
    folder = os.path.join(args.data, 'offsite')
    for name in (signal.SIGHUP, signal.SIGTERM):    # a dropped connection too removes temporary files
        signal.signal(name, signal.default_int_handler)
    try:
        if args.cmd == 'setup':
            cmd_setup(folder)
        elif args.cmd == 'status':
            cmd_status(folder)
        elif args.cmd == 'list':
            cmd_list(folder)
        else:
            cmd_restore(folder, args.object, args.destination)
    except (EOFError, KeyboardInterrupt):
        sys.exit('\nStopped.')
    except (OffsiteError, OSError) as e:
        sys.exit('Failed: %s.' % reason(e))


if __name__ == '__main__':
    main()
