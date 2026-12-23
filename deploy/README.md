# Deploying Daybreak

User data (accounts, progress, error reports) lives on the owner's Mac. Cloudflare stores none of it, except
encrypted backup copies if you turn on [off-Mac copies](#off-mac-copies-cloudflare-r2):

```
students ──► https://sat.constantinodev.com       Cloudflare Worker "daybreak": static app only, no database
         └─► https://sat-api.constantinodev.com   Cloudflare Tunnel ──► Mac: server/app.py + SQLite
you ──ssh──► Mac (as root)                         install, updates, admin
```

The app is static and caches itself for offline use, so it keeps working when the Mac
is off or asleep. Only account sync and error reports need the server: reports wait in
a queue on the student's device and send themselves once the API answers again.

The API name is one label deep on purpose: Cloudflare's free certificate doesn't cover
`api.sat.constantinodev.com`.

## Cost

| Item | Cost |
|---|---|
| Domain (a `.com` at Cloudflare Registrar, sold at cost) | about $10 to $11 a year |
| Cloudflare Worker static hosting and HTTPS | $0 |
| Cloudflare DNS and Cloudflare Tunnel | $0 |
| Tailscale (Personal plan), if you SSH from outside your network | $0 |
| The server (Python standard library + SQLite on your Mac) | $0 |
| **Total** | **under $15 for the first year** |

Prices are approximate; check them when you buy. No paid services, no paid dependencies.
The Mac's electricity is the only other cost.

## Install over SSH on the Mac

Everything below is typed in a root shell on the Mac (`ssh root@<mac-name>`), so no command needs `sudo`
in front of it. The Mac needs the command-line tools (`xcode-select --install`), which provide `git` and
`/usr/bin/python3`.

```bash
umask 022
git clone https://github.com/sudo-nkop/sat-prep-app /usr/local/daybreak
cd /usr/local/daybreak
bash deploy/mac-install.sh server
bash deploy/mac-install.sh tunnel
curl https://sat-api.constantinodev.com/api/health      # {"ok": true, ...}
```

`tunnel` asks for the token and hides what you paste. Copy it from the Cloudflare dashboard >
**Networking > Tunnels > daybreak > Overview > Tunnel token**. Paste only the token.

> **Do not run the dashboard's `cloudflared service install` command on this Mac.** It manages the
> `com.cloudflare.cloudflared` service, which is the tunnel your other system already uses.

What gets installed:

| What | Where |
|---|---|
| Role account that runs both processes | `_daybreak` |
| Code (root-owned, read-only to the service) | `/usr/local/daybreak` |
| Database, `env`, `tunnel-token`, `backups/` (`_daybreak`, 700/600) | `/Library/Application Support/Daybreak` |
| Logs (`_daybreak`, 700) | `/Library/Logs/Daybreak` |
| LaunchDaemons (start at boot, nobody needs to log in) | `/Library/LaunchDaemons/com.daybreak.server.plist`, `com.daybreak.cloudflared.plist` |
| `cloudflared`, only if none was found | `/usr/local/bin/cloudflared` |

The server listens on `127.0.0.1:8765` only. The dashboard tunnel `daybreak` sends
`sat-api.constantinodev.com` paths starting `/api/` to it; its DNS record already exists. `tunnel` needs
`cloudflared` 2025.4.0 or later and stops if the installed one is older (it never upgrades it). The script
only ever loads, stops or replaces the two `com.daybreak.*` services.

Keep the Mac from sleeping. With FileVault on, nothing starts after a reboot until the disk is unlocked.

## Day-to-day

| Task | Command (root, on the Mac) |
|---|---|
| Update | `cd /usr/local/daybreak && umask 022 && git pull && bash deploy/mac-install.sh server` |
| Server logs | `tail -f /Library/Logs/Daybreak/server.err.log` |
| Tunnel logs | `tail -f /Library/Logs/Daybreak/cloudflared.err.log` |
| Read `ADMIN_TOKEN` | `grep ADMIN_TOKEN= "/Library/Application Support/Daybreak/env"` |
| Restart server | `launchctl kickstart -k system/com.daybreak.server` |
| Restart tunnel | `launchctl kickstart -k system/com.daybreak.cloudflared` |
| Replace the tunnel token | `rm "/Library/Application Support/Daybreak/tunnel-token" && bash /usr/local/daybreak/deploy/mac-install.sh tunnel` |

If an update changes `deploy/cloudflared/`, also run `bash deploy/mac-install.sh tunnel`.

The server's CLI must run as `_daybreak`, so that no database file ends up owned by root (`sudo -u` here
drops root's rights). List open reports:

```bash
sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/app.py --env-file "/Library/Application Support/Daybreak/env" reports
```

In the same command, replace `reports` with `resolve <id>` or `reset-password <email>`. Over HTTPS from
anywhere: `curl -H "Authorization: Bearer <ADMIN_TOKEN>" https://sat-api.constantinodev.com/api/admin/reports`.

## Back up the database

All accounts, progress and reports are in `/Library/Application Support/Daybreak/daybreak.sqlite3`.
This takes a consistent snapshot while the server runs:

```bash
sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/app.py --env-file "/Library/Application Support/Daybreak/env" backup "/Library/Application Support/Daybreak/backups/daybreak-$(date +%Y%m%d-%H%M%S).sqlite3"
```

Run it weekly, delete old snapshots when you like, and keep a copy off the Mac (Time Machine, or `scp`).
To restore: `launchctl bootout system/com.daybreak.server`, then
`cd "/Library/Application Support/Daybreak" && rm -f daybreak.sqlite3-wal daybreak.sqlite3-shm && sudo -u _daybreak cp backups/<snapshot> daybreak.sqlite3`,
then `bash /usr/local/daybreak/deploy/mac-install.sh server`.

## Off-Mac copies (Cloudflare R2)

Optional. Each finished backup is also compressed, encrypted on the Mac, and uploaded to a private R2 bucket,
so losing the Mac doesn't lose the data. Cloudflare only ever gets encrypted files named by date.

| Copies | Uploaded |
|---|---|
| `daily/` | every daily backup |
| `login/` | the latest login or logout backup, at most one every 15 minutes |

If an upload fails, it's tried 3 more times over about 13 minutes, then one line goes to the log and the next
backup tries again. An upload is skipped, and logged, if it would leave less than 5 GB free on the disk. The
server, logins and the backups on the Mac carry on as usual either way.

### Set up

In the Cloudflare dashboard:

1. **R2 > Create bucket.** Keep it private: no public access, no custom domain, no jurisdiction.
2. In the bucket's **Settings > Object lifecycle rules**, delete objects under `daily/` after 30 days and under
   `login/` after 3 days. Nothing on the Mac deletes copies, so without these rules they pile up forever.
3. **R2 > Manage API tokens > Create.** Permission **Object Read & Write**, applied to **this bucket only**.
   Keep the page open: it shows the access key ID and the secret once.

Then on the Mac:

```bash
bash /usr/local/daybreak/deploy/mac-install.sh offsite
```

It asks for the bucket name, account ID, access key ID and secret, shows your **recovery key**, then uploads a
small test file, downloads it, decrypts it and compares it. Off-Mac copies are on only if it says `It works`.
Run it again to change the settings: it keeps the recovery key.

### The recovery key

Save it in your password manager, with the R2 access key and secret beside it. **If the Mac is lost, the copies
can't be opened without it, by you, Cloudflare or anyone else.** While the Mac still works, you can read it again
(as root):

```bash
cat "/Library/Application Support/Daybreak/offsite/recovery-key"
```

### Check it

```bash
sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/offsite.py status
grep -h "Off-Mac copy failed" /Library/Logs/Daybreak/*.err.log | tail -n 3
```

### Restore

This works on any Mac or Linux computer with Python 3.9+ and `openssl`, from a clone of this repository. It asks
for the R2 settings and the recovery key, never overwrites a file, and ends with SQLite's integrity check:

```bash
python3 server/offsite.py list
python3 server/offsite.py restore daily/20261223-042003Z.enc ~/daybreak-restored.sqlite3
```

On a new Mac:

1. Install the server (see [Install over SSH on the Mac](#install-over-ssh-on-the-mac)).
2. Restore the newest copy into its data folder:

   ```bash
   sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/offsite.py list
   sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/offsite.py restore daily/<name>.enc "/Library/Application Support/Daybreak/backups/from-r2.sqlite3"
   ```

3. Put `from-r2.sqlite3` in place as the backup section above describes.
4. Run `mac-install.sh offsite` again. It makes a **new** recovery key. Save it, and keep the old one until the
   old copies have expired.

Try a restore now and then: a backup nobody has opened is only a hope.

### Storage and cost

R2's free allowance is 10 GB and 1 million uploads a month. This makes at most about 3,000 uploads a month. The
table assumes the two rules above (which can run a day late) and that a copy is half the size of the database:

| Database | Quiet: 5 login copies a day | Most possible: 96 a day |
|---|---|---|
| 1 MB | 0.03 GB | 0.2 GB |
| 10 MB | 0.3 GB | 2 GB |
| 50 MB | 1.3 GB | 10 GB |
| 300 MB | 8 GB | 62 GB |

Past 10 GB, R2 charges about $0.015 per GB a month. To use less, shorten the `login/` rule first. `status` shows
the real size of a copy. One upload holds up to 4.9 GB.

### Deleted accounts

A deleted account stays inside the encrypted copies made before the deletion until they expire: up to about 31
days with the rules above. If you restore an older copy, delete the account again.

## Uninstall

```bash
launchctl bootout system/com.daybreak.cloudflared
launchctl bootout system/com.daybreak.server
rm /Library/LaunchDaemons/com.daybreak.cloudflared.plist /Library/LaunchDaemons/com.daybreak.server.plist
rm -rf /usr/local/daybreak
```

This keeps the data, logs and the `_daybreak` account that owns them. Copies in R2 stay until they expire, or
until you empty the bucket in the dashboard. To delete those too, for good:

```bash
rm -rf "/Library/Application Support/Daybreak" /Library/Logs/Daybreak
sysadminctl -deleteUser _daybreak -keepHome   # its home is a shared system folder
```

## Domain and front end

`constantinodev.com` is a zone in your Cloudflare account. Cloudflare Workers Builds deploys the `daybreak`
Worker from `workers/` on every push to `main`; it serves `www/` only, on `sat.constantinodev.com` (see
`workers/README.md`). `www/config.js` already points `apiBase` at `https://sat-api.constantinodev.com`.
To check the whole path: open the site, create an account under Settings > Account, Sync now, then report
a question and list the reports.

## Fallback with no domain: Tailscale Funnel

`tailscale funnel --bg 8765` gives the Mac a public `https://<mac-name>.<tailnet>.ts.net` address for $0
(run `tailscale funnel status` first if the Mac already uses Funnel or Serve). Set `apiBase` in
`www/config.js` to that address.
