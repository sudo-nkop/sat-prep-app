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
recovery key and that salt, so both, and the IV openssl derives, are new for every copy.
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
RESERVE = 5 * 1024 ** 3          # bytes an upload's temporary files must leave free on the disk
MAX_UPLOAD = 4900 * 1024 ** 2    # R2 takes just under 5 GiB in one request
CHUNK = 1 << 16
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
    try:
        with open(os.path.join(folder, 'settings.json')) as f:
            r2 = json.load(f)
        if all(re.fullmatch(pattern, r2[name]) for name, pattern in SETTINGS.items()):
            return r2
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


def derive(key, salt):
    """The AES passphrase and the HMAC key for one copy."""
    raw = parse_key(key)
    return (hmac.new(raw, b'daybreak offsite encrypt' + salt, 'sha256').hexdigest(),
            hmac.new(raw, b'daybreak offsite authenticate' + salt, 'sha256').digest())


@contextlib.contextmanager
def openssl(mode, passphrase, source, stdout):
    """Runs `openssl enc` on a file. The passphrase goes through a pipe: never arguments or environment."""
    command = [OPENSSL, 'enc', mode, '-aes-256-cbc', '-md', 'sha256', '-pbkdf2', '-iter', '10000',
               '-pass', 'stdin', '-in', source]
    try:
        p = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=stdout, stderr=subprocess.DEVNULL,
                             env={'PATH': os.environ.get('PATH', os.defpath)})
    except OSError as e:
        raise OffsiteError("openssl didn't start (%s)" % reason(e))
    try:
        with contextlib.suppress(BrokenPipeError), p.stdin:
            p.stdin.write(passphrase.encode() + b'\n')
        yield p
        if p.wait():
            raise OffsiteError('openssl failed')
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        if p.stdout:
            p.stdout.close()


def encrypt(source, dest, key):
    """Write the encrypted copy of `source`. Returns its SHA-256 and size."""
    salt = secrets.token_bytes(32)
    passphrase, mac_key = derive(key, salt)
    packed = dest + '.gz'
    try:
        with open(source, 'rb') as f, open(os.open(packed, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600), 'wb') as out:
            with gzip.GzipFile(filename='', fileobj=out, mode='wb', compresslevel=6) as z:
                shutil.copyfileobj(f, z, CHUNK)
        with open(os.open(dest, os.O_CREAT | os.O_TRUNC | os.O_RDWR, 0o600), 'w+b') as out:
            with openssl('-e', passphrase, packed, out):
                pass
            # LibreSSL exits 0 even when the disk filled up, so check the length: 16 bytes of header, then padding.
            size = os.path.getsize(dest)
            if size != 16 + (os.path.getsize(packed) // 16 + 1) * 16:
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
        return sha.hexdigest(), size + TRAILER
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.remove(packed)


def decrypt(source, dest, key):
    """Check the downloaded file `source`, and only then decrypt it. Shortens `source`."""
    with open(source, 'r+b') as f:
        size = f.seek(0, os.SEEK_END) - TRAILER
        f.seek(max(size, 0))
        trailer = f.read()
        if size <= 0 or not trailer.startswith(MAGIC):
            raise OffsiteError("this isn't a complete Daybreak copy: it was changed or cut off")
        salt, tag = trailer[-64:-32], trailer[-32:]
        passphrase, mac_key = derive(key, salt)
        mac, left = hmac.new(mac_key, digestmod='sha256'), size
        f.seek(0)
        while left:
            chunk = f.read(min(CHUNK, left))
            left -= len(chunk)
            mac.update(chunk)
        mac.update(MAGIC + salt)
        if not hmac.compare_digest(mac.digest(), tag):
            raise OffsiteError('wrong recovery key, or the copy was changed. Nothing was decrypted')
        f.truncate(size)
    try:
        with openssl('-d', passphrase, source, subprocess.PIPE) as p, \
                open(os.open(dest, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
            shutil.copyfileobj(gzip.GzipFile(fileobj=p.stdout), out, CHUNK)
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
        got = 0
        for chunk in iter(lambda: resp.read(CHUNK), b''):
            got += len(chunk)
            write(out, chunk)
        if str(got) != resp.headers.get('Content-Length', str(got)):
            raise OffsiteError('the download was cut off; try again')
    except (OSError, http.client.HTTPException) as e:
        raise OffsiteError("couldn't reach R2 (%s)" % reason(e), retry=True)
    finally:
        if conn:
            conn.close()


def write(out, chunk):
    try:
        out.write(chunk)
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
            try:
                if kind == 'login':
                    status['login_started'] = time.time()
                    save_private(os.path.join(folder, 'status.json'), json.dumps(status))
                name, size = send_file(folder, kind, take())
                status[kind] = {'object': name, 'bytes': size, 'time': time.time()}
                status.pop('failure', None)
            except Exception as e:
                status['failure'] = {'time': time.time(), 'reason': reason(e)}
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
        if shutil.disk_usage(folder).free < 2 * os.path.getsize(path) + RESERVE:
            raise OffsiteError('not enough free disk space (it must leave %d GB free)' % (RESERVE // 1024 ** 3))
        name = object_name(path, kind)
        sha, size = encrypt(path, encrypted, key)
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


def check_round_trip(folder, r2, key):
    """Upload, find, download, decrypt and compare a small random file."""
    with tempfile.TemporaryDirectory(prefix='check-', dir=folder) as tmp:
        sample, encrypted, back, opened = (os.path.join(tmp, n) for n in ('sample', 'encrypted', 'back', 'opened'))
        with open(sample, 'wb') as f:
            f.write(secrets.token_bytes(200000))
        sha, size = encrypt(sample, encrypted, key)
        upload(r2, 'check/setup.enc', encrypted, sha, size)
        if ('check/setup.enc', size) not in list_objects(r2, 'check/'):
            raise OffsiteError("the test copy was uploaded but isn't in the bucket's list")
        with open(back, 'wb') as f:
            request(r2, 'GET', 'check/setup.enc', out=f)
        decrypt(back, opened, key)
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
        save_private(key_file, key + '\n')
        print('\nYour recovery key, shown only this once:\n\n    %s\n\n'
              'Save it in your password manager now. If this Mac is lost, the copies can only be opened with\n'
              'this key: without it they are useless, and nobody can recover it.\n' % key, flush=True)
        input("Press Return once it's saved: ")
    print('Checking: upload, download, decrypt, compare...', flush=True)
    check_round_trip(folder, r2, key)
    save_private(os.path.join(folder, 'settings.json'), json.dumps(r2))
    print('It works. Off-Mac copies are on, starting with the next backup.')


def kb(size):
    return '{:,} KB'.format(-(-size // 1000))


def cmd_status(folder):
    if not configured(folder):
        print('Off-Mac copies are not set up.')
        return
    status = load_status(folder)

    def when(t):
        return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    for kind in ('daily', 'login'):
        last = status.get(kind)
        print('Last %s copy uploaded: %s' % (kind, '%s, %s, %s' % (when(last['time']), last['object'], kb(last['bytes']))
                                             if last else 'none yet'))
    if 'failure' in status:
        print('The latest try failed: %s, %s' % (when(status['failure']['time']), status['failure']['reason']))


def cmd_list(folder):
    r2 = load_settings(folder) if configured(folder) else ask_settings()
    for name, size in list_objects(r2, 'daily/') + list_objects(r2, 'login/'):
        if OBJECT.fullmatch(name):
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
    if not OBJECT.fullmatch(name):
        raise OffsiteError('give a name exactly as `list` shows it')
    if os.path.lexists(dest):
        raise OffsiteError('the destination already exists; choose a new name')
    if not os.path.isdir(os.path.dirname(dest)):
        raise OffsiteError("the destination's folder doesn't exist")
    r2 = load_settings(folder) if configured(folder) else ask_settings()
    key = getpass.getpass('Recovery key (hidden): ')
    parse_key(key)
    with tempfile.TemporaryDirectory(prefix='.daybreak-restore-', dir=os.path.dirname(dest)) as tmp:
        encrypted, opened = os.path.join(tmp, 'encrypted'), os.path.join(tmp, 'opened')
        with open(encrypted, 'wb') as f:
            request(r2, 'GET', name, out=f)
        decrypt(encrypted, opened, key)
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
