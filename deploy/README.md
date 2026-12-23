# Deploying Daybreak

User data (accounts, progress, error reports) lives on the owner's Mac, not in Cloudflare:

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
| Hidden role account that runs both processes, and its own group | `_daybreak` |
| Code (root-owned, read-only to the service) | `/usr/local/daybreak` |
| Database, `env`, `tunnel-token`, `backups/` (`_daybreak`, 700/600) | `/Library/Application Support/Daybreak` |
| Logs (`_daybreak`, 700) | `/Library/Logs/Daybreak` |
| LaunchDaemons (work with nobody logged in) | `/Library/LaunchDaemons/com.daybreak.server.plist`, `com.daybreak.backup.plist`, `com.daybreak.cloudflared.plist` |
| `cloudflared`, only if none was found | `/usr/local/bin/cloudflared` |

`_daybreak` has no shell, an empty home, a random password nobody keeps, and is in neither `admin` nor
`staff`, so it can't read files that are shared with `staff`. Its user ID can be any unused one. Over SSH,
`sysadminctl` may report `Error:-14120` while still creating the account; the script checks what was made
and carries on if it is safe, or stops and says which check failed.

The server listens on `127.0.0.1:8765` only. The dashboard tunnel `daybreak` sends
`sat-api.constantinodev.com` paths starting `/api/` to it; its DNS record already exists. `tunnel` needs
`cloudflared` 2025.4.0 or later and stops if the installed one is older (it never upgrades it). The script
only ever loads, stops or replaces the three `com.daybreak.*` services.

Keep the Mac from sleeping. With FileVault on, nothing starts after a reboot until the disk is unlocked.

## Day-to-day

| Task | Command (root, on the Mac) |
|---|---|
| Update | `cd /usr/local/daybreak && umask 022 && git pull && bash deploy/mac-install.sh server` |
| Server logs | `tail -f /Library/Logs/Daybreak/server.err.log` |
| Tunnel logs | `tail -f /Library/Logs/Daybreak/cloudflared.err.log` |
| Read `ADMIN_TOKEN` | `grep ADMIN_TOKEN= "/Library/Application Support/Daybreak/env"` |
| Restart server | `launchctl kickstart -k system/com.daybreak.server` |
| Newest backups | `ls -lt "/Library/Application Support/Daybreak/backups" \| head` |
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

## Backups

All accounts, progress and reports are in `/Library/Application Support/Daybreak/daybreak.sqlite3`. The
installer sets up two kinds of automatic backup, both in `backups/` next to it and both run as `_daybreak`:

| Kind | When | Kept | File name |
|---|---|---|---|
| Daily (`com.daybreak.backup`) | 04:20, the Mac's local time, and each time you run `mac-install.sh server` | newest 14 | `daybreak-daily-<UTC date and time>Z.sqlite3` |
| Login | after each login, signup and logout, in the background; those that arrive during a backup share the next one | newest 20 | `daybreak-login-<UTC date and time>Z.sqlite3` |

A file with one of these names is complete and has passed SQLite's integrity check. A failed run leaves the
earlier backups alone and logs one line. Each kind deletes only its own oldest files, so your own copies stay.

If the Mac is asleep at 04:20, macOS runs the daily backup when it wakes, once even if it slept through
several days. If the Mac is off, that day's backup is skipped until the next 04:20
([Apple's documentation](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html)).

**Limits:**

- The backups are on the same disk as the database. They don't protect against losing the Mac or its disk:
  for that, copy one off the Mac now and then (`scp`).
- A deleted account stays in older backups until both kinds have been pruned. For the daily ones that is up
  to 14 days with daily runs. For the login ones it depends on how often people log in: 20 more login
  backups, which can take minutes or months.
- All 34 copies together use about 34 times the size of the database: a 300 MB database needs about 10 GB,
  and a backup of that size took half a second on a Linux test machine. An automatic backup is
  skipped, and logged, if it would leave less than 5 GB free on the disk.

To turn the login backups off, set `LOGIN_BACKUPS=0` in the `env` file and restart the server. Deleting the
line doesn't work for long: the installer adds it back.

### Check the last backup

```bash
ls -lt "/Library/Application Support/Daybreak/backups" | head              # newest first, local time
tail -n 3 /Library/Logs/Daybreak/backup.log /Library/Logs/Daybreak/backup.err.log   # daily: successes, failures
grep "Login backup failed" /Library/Logs/Daybreak/server.err.log | tail -n 3
launchctl kickstart system/com.daybreak.backup                             # make a daily one now
```

### Make one yourself

These are never deleted automatically. Good before risky changes:

```bash
sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/app.py --env-file "/Library/Application Support/Daybreak/env" backup "/Library/Application Support/Daybreak/backups/daybreak-$(date +%Y%m%d-%H%M%S).sqlite3"
```

### Restore

This puts everything back as it was at that moment: later signups and progress on the server are gone,
passwords changed since then are the old ones, and accounts deleted since then are back (delete them again).
First set the backup's file name, and go on only if this lists it:

```bash
backup="daybreak-daily-....sqlite3"
cd "/Library/Application Support/Daybreak" && ls -l "backups/$backup"
```

Then, in the same shell:

```bash
launchctl bootout system/com.daybreak.server
while launchctl print system/com.daybreak.server >/dev/null 2>&1; do sleep 1; done   # wait until it has stopped
old="before-restore-$(date +%Y%m%d-%H%M%S)"
sudo -u _daybreak mkdir -m 700 "$old"
sudo -u _daybreak mv daybreak.sqlite3* "$old/"                             # the current database, kept just in case
sudo -u _daybreak cp "backups/$backup" daybreak.sqlite3
bash /usr/local/daybreak/deploy/mac-install.sh server                      # starts it, checks it, makes a backup
```

Once the app works, delete the `before-restore-...` folder: it holds personal data and nothing prunes it.

## Uninstall

```bash
launchctl bootout system/com.daybreak.cloudflared
launchctl bootout system/com.daybreak.server
launchctl bootout system/com.daybreak.backup
rm /Library/LaunchDaemons/com.daybreak.cloudflared.plist /Library/LaunchDaemons/com.daybreak.server.plist /Library/LaunchDaemons/com.daybreak.backup.plist
rm -rf /usr/local/daybreak
```

This keeps the data, logs, and the `_daybreak` account and group that own them. To delete those too, for good:

```bash
rm -rf "/Library/Application Support/Daybreak" /Library/Logs/Daybreak
sysadminctl -deleteUser _daybreak -keepHome   # its home is a shared system folder
dscl . -read /Users/_daybreak >/dev/null 2>&1 || dseditgroup -q -o delete -n . _daybreak   # group, once the account is gone
```

macOS may refuse to delete the account over SSH, which lacks Full Disk Access. Leaving the account and
its group is harmless.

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

Don't invite students this way without a code change first: `TRUST_PROXY=1` trusts the `CF-Connecting-IP`
header, which Cloudflare sets but Funnel may pass through from the visitor, so the login limits could be dodged.
