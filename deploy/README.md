# Deploying Daybreak

**The Mac is the later home, not the current one.** For now accounts, progress and error reports are
on Cloudflare (the `daybreak-api` Worker and its D1 database, `workers/README.md`). This is how it
looks after [the switch](#switch-from-cloudflare-to-the-mac):

```
students ──► https://sat.constantinodev.com       Cloudflare Worker "daybreak": static app only, no database
         └─► https://sat-api.constantinodev.com   Cloudflare Tunnel ──► Mac: server/app.py + SQLite
you ──ssh──► Mac (as root)                         install, updates, admin
```

The app is static and caches itself for offline use, so it keeps working when the Mac
is off or asleep. Only account sync and error reports need the server: reports wait in
a queue on the student's device and send themselves once the API answers again.

After the switch, the only student data left on Cloudflare is D1's old copy, until you delete it, and encrypted
backups in R2, only if you set up [off-Mac copies](#off-mac-copies-cloudflare-r2).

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
curl http://127.0.0.1:8765/api/health                   # {"ok": true, ...}: the server itself
grep "Registered tunnel connection" /Library/Logs/Daybreak/cloudflared.log | tail -n 1
```

Until the switch, `https://sat-api.constantinodev.com` is answered by Cloudflare, not by this Mac
(its health answer has `"backend": "workers"`), so it says nothing about the Mac.

`tunnel` asks for the token and hides what you paste. Copy it from the Cloudflare dashboard >
**Networking > Tunnels > daybreak > Overview > Tunnel token**. Paste only the token.

If the last command prints nothing after a minute, run the tunnel by hand to see why. Problems such as a
mistyped token are shown only there, not in the log. Ctrl-C ends it:

```bash
/usr/bin/python3 -I -c '
import grp, os, plistlib, pwd
p = plistlib.load(open("/Library/LaunchDaemons/com.daybreak.cloudflared.plist", "rb"))
u = pwd.getpwnam(p["UserName"])
gid = grp.getgrnam(p["GroupName"]).gr_gid if "GroupName" in p else u.pw_gid
os.setgroups([gid]); os.setgid(gid); os.setuid(u.pw_uid)
a = p["ProgramArguments"]
i = a.index("--log-directory"); del a[i:i + 2]   # so that everything prints here
os.execve(a[0], a, {"HOME": "/var/empty"})
'
```

It runs as `_daybreak`, with the same group as the installed tunnel.

> **Do not run the dashboard's `cloudflared service install` command on this Mac.** It manages the
> `com.cloudflare.cloudflared` service, which is the tunnel your other system already uses.

What gets installed:

| What | Where |
|---|---|
| Hidden role account that runs both processes, and its own group | `_daybreak` |
| Code (root-owned, read-only to the service) | `/usr/local/daybreak` |
| Database, `env`, `tunnel-token`, `backups/`, and `offsite/` once off-Mac copies are set up (`_daybreak`, 700/600) | `/Library/Application Support/Daybreak` |
| Logs (`_daybreak`, 700) | `/Library/Logs/Daybreak` |
| LaunchDaemons (work with nobody logged in) | `/Library/LaunchDaemons/com.daybreak.server.plist`, `com.daybreak.backup.plist`, `com.daybreak.cloudflared.plist` |
| `cloudflared`, only if none was found | `/usr/local/bin/cloudflared` |

`_daybreak` has no shell, an empty home, a random password nobody keeps, and is in neither `admin` nor
`staff`, so it can't read files that are shared with `staff`. Its user ID can be any unused one. Over SSH,
`sysadminctl` may report `Error:-14120` while still creating the account; the script checks what was made
and carries on if it is safe, or stops and says which check failed.

If macOS refuses to take the account out of `staff`, the script says so, leaves the account alone and
starts its processes with one group only (`GroupName` and `InitGroups` in the three plists), after
testing on this Mac that they can't then read `wheel`, `staff` or `admin` files. This is weaker: the
account is still listed in `staff`, so the `sudo -u _daybreak` commands on this page run with that
access, and so would a new job that a broken-into Daybreak process managed to start through `launchd`
or `cron`.

The server listens on `127.0.0.1:8765` only. The dashboard tunnel `daybreak` sends
`sat-api.constantinodev.com` paths starting `/api/` to it; its DNS record already exists. `tunnel` needs
`cloudflared` 2025.4.0 or later and stops if the installed one is older (it never upgrades it). The script
only ever loads, stops or replaces the three `com.daybreak.*` services.

Keep the Mac from sleeping. With FileVault on, nothing starts after a reboot until the disk is unlocked.

## Switch from Cloudflare to the Mac

While the route `sat-api.constantinodev.com/api/*` exists, Cloudflare's `daybreak-api` Worker answers
that address. Deleting the route sends it through the tunnel to the Mac. `www/config.js` doesn't change.

**Block all writes before exporting, and keep them blocked until the route is gone.** A sync that
reaches D1 after the export is not only missing on the Mac: the app has recorded it as synced, so at the
next sync with the Mac it reads it as deleted and **removes it from the student's device too**.

What students get during the switch:

| What they do | What happens |
|---|---|
| Practise | Works. Progress stays on the device and syncs after they log in again |
| Sync, sign up, log in, delete an account | Fails with "can't reach the server" or similar. Nothing is stored or lost; they try again later |
| Send a report | Waits on the device and sends itself later (the newest 50) |
| After the switch | They are logged out once (sessions aren't moved) and log in with the same password |

1. **Mac ready.** [Install](#install-over-ssh-on-the-mac) `server` and `tunnel`, and run both checks there.
2. **Block writes.** Cloudflare dashboard > `constantinodev.com` > **Security rules** > create a custom
   rule with expression `(http.host eq "sat-api.constantinodev.com")` and action **Block**. It applies to
   everyone, you included. Wait a minute, then this must print `403`:
   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://sat-api.constantinodev.com/api/health
   ```
   If it doesn't, stop here.
3. **Export from D1**, on a computer with a browser and Node 22.19 or later, in your own clone of the
   repository (not `/usr/local/daybreak`, and not as root):
   ```bash
   cd workers && npm ci && npx wrangler login
   node scripts/export-to-mac.mjs --remote ~/daybreak-export.json
   scp ~/daybreak-export.json root@<mac-name>:/var/root/     # it holds password hashes
   rm ~/daybreak-export.json
   ```
   Note the three counts it prints.
4. **Import on the Mac**, in a root shell:
   ```bash
   D="/Library/Application Support/Daybreak"
   app() { sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/app.py --env-file "$D/env" "$@"; }
   app backup "$D/backups/before-switch.sqlite3"
   sudo -u _daybreak tee "$D/backups/export.json" < /var/root/daybreak-export.json >/dev/null
   app import "$D/backups/export.json"
   ```
   The counts must match the export's, with `0 already existed`. An account that already existed on the
   Mac (a test sign-up, say) keeps the Mac's password and progress and **drops D1's**. If the Mac holds
   only test data, run the import again with `--replace`, which wipes the Mac's database first. If not,
   stop and sort out those accounts before going on. When the counts are right:
   ```bash
   rm "$D/backups/export.json" /var/root/daybreak-export.json
   ```
5. **Delete the route.** Workers & Pages > `daybreak-api` > Settings > Domains & Routes. Delete the route
   only. Leave the DNS record for `sat-api`: it points at the tunnel.
6. **Check** with only your own address let through: edit the rule to
   `(http.host eq "sat-api.constantinodev.com" and ip.src ne <your public IP>)`
   (`curl https://cloudflare.com/cdn-cgi/trace` shows it on the `ip=` line; be on a network no student shares).
   Then, from that address:
   ```bash
   curl https://sat-api.constantinodev.com/api/health     # "ok": true and no "backend"
   ```
   Log in on the site with a student-type test account made before the switch, and sync.
7. **Open.** Delete the block rule.

The Mac has its own `ADMIN_TOKEN`. The `daybreak-api` Worker and D1 stay as they were, with no public
address. Once you're sure you won't go back, delete both: D1 still holds students' data.

### Go back to Cloudflare

* **Before step 7** (nothing but your own tests reached the Mac): add the route again (Workers & Pages >
  `daybreak-api` > Settings > Domains & Routes > Add > Route, zone `constantinodev.com`, route
  `sat-api.constantinodev.com/api/*`), then delete the block rule.
* **After step 7** the Mac has newer data than D1, so move it back first, the same way round: block
  writes (step 2); on the Mac `app export "$D/backups/export.json"` and copy that file to your computer;
  there, in `workers/`:
  ```bash
  node scripts/import-from-mac.mjs export.json --replace --out import.sql
  npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --file import.sql
  rm export.json import.sql     # they hold password hashes; delete the Mac's copy too
  ```
  Read every `warning:` line before running the second command. Then add the route, check that health
  says `"backend": "workers"`, and delete the block rule. **Don't leave out `--replace`**: without it D1
  keeps its old copy of each account, and students' devices then delete the newer progress.

## Day-to-day

| Task | Command (root, on the Mac) |
|---|---|
| Update | `cd /usr/local/daybreak && umask 022 && git pull && bash deploy/mac-install.sh server` |
| Server logs | `tail -F /Library/Logs/Daybreak/server.err.log` (at 5 MB it becomes `server.err.log.1` and a new one starts) |
| Tunnel logs | `tail -F /Library/Logs/Daybreak/cloudflared.log` (JSON lines; at 1 MB a new file starts, and 5 older ones are kept) |
| Read `ADMIN_TOKEN` | `grep ADMIN_TOKEN= "/Library/Application Support/Daybreak/env"` |
| Turn on password-reset emails | Put the Resend key in `RESEND_API_KEY=` in the same `env` file (add `MAIL_FROM=Conti's Review <no-reply@mail.constantinodev.com>` and `APP_URL=https://sat.constantinodev.com` if they're missing), then restart the server. Setting up Resend: `workers/README.md` |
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
anywhere: `curl -H "Authorization: Bearer <ADMIN_TOKEN>" https://sat-api.constantinodev.com/api/admin/reports`
(after the switch; before it, that address is Cloudflare's).

## Backups

All accounts, progress and reports are in `/Library/Application Support/Daybreak/daybreak.sqlite3`. The
installer sets up two kinds of automatic backup, both in `backups/` next to it and both run as `_daybreak`:

| Kind | When | Kept | File name |
|---|---|---|---|
| Daily (`com.daybreak.backup`) | 04:20, the Mac's local time, and each time you run `mac-install.sh server` | newest 14 | `daybreak-daily-<UTC date and time>Z.sqlite3` |
| Login | after a login, signup or logout, in the background; those within 5 minutes of the last login backup share one at the end of that time | newest 20 | `daybreak-login-<UTC date and time>Z.sqlite3` |

A file with one of these names is complete and has passed SQLite's integrity check. A failed run leaves the
earlier backups alone and logs one line. A failed login backup is tried again every 5 minutes until one works,
and logs one line a day meanwhile. Each kind deletes only its own oldest files, so your own copies stay.

If the Mac is asleep at 04:20, macOS runs the daily backup when it wakes, once even if it slept through
several days. If the Mac is off, that day's backup is skipped until the next 04:20
([Apple's documentation](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html)).

**Limits:**

- The backups are on the same disk as the database. They don't protect against losing the Mac or its disk:
  for that, set up [Off-Mac copies](#off-mac-copies-cloudflare-r2).
- A deleted account stays in older backups until both kinds have been pruned. For the daily ones that is up
  to 14 days with daily runs. For the login ones it takes 20 more login backups: at least an hour and
  a half, or months if few people log in. New backups don't contain it: they are written from the current rows
  only. In the database file itself the server overwrites deleted data, but traces can remain for a while.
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

> **It can also remove newer progress from students' own devices.** At its next sync, the app takes anything
> that was synced before and is now missing on the server as deleted, and deletes it on the device too. Use
> the newest backup that is good.

Set the backup's file name:

```bash
backup="daybreak-daily-....sqlite3"
```

Then, in the same shell, paste all of this. It is one command: if a step fails, the rest is skipped.

```bash
now="$(date +%Y%m%d-%H%M%S)" &&
cd "/Library/Application Support/Daybreak" &&
test -f "backups/$backup" &&
sudo -u _daybreak cp "backups/$backup" "backups/restored-$now.sqlite3" &&
sudo -u _daybreak cp "backups/restored-$now.sqlite3" restore.tmp &&
sudo -u _daybreak mkdir -m 700 "before-restore-$now" &&
{ launchctl bootout system/com.daybreak.server || true; } &&
for i in $(seq 60); do launchctl print system/com.daybreak.server >/dev/null 2>&1 || break; sleep 1; done &&
! launchctl print system/com.daybreak.server >/dev/null 2>&1 &&
sudo -u _daybreak mv daybreak.sqlite3* "before-restore-$now/" &&
sudo -u _daybreak mv restore.tmp daybreak.sqlite3 &&
bash /usr/local/daybreak/deploy/mac-install.sh server ||
echo "STOPPED: the restore did not finish. See the message above."
```

It works on copies and stops the server only once they are complete. If the server hasn't stopped after about a
minute, the restore gives up. It ends with `Server is up` and `Backup worked`. After `STOPPED`, check whether `daybreak.sqlite3` is still there. If it is, fix the cause
and paste the command again, or run `bash /usr/local/daybreak/deploy/mac-install.sh server` to go on with the
data that is there. If it isn't, move the files in the newest `before-restore-...` folder back first: without
them, the server would start empty.

Once the app works, delete the `before-restore-...` folders and `backups/restored-...` files: they hold
personal data and nothing prunes them.

## Off-Mac copies (Cloudflare R2)

Optional. Each finished backup is also compressed, encrypted on the Mac, and uploaded to a private R2 bucket,
so losing the Mac doesn't lose the data. R2 only ever gets encrypted files named by date. Backups you make
yourself and the `restored-...` files are never uploaded.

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
2. In the bucket's **Settings > Object lifecycle rules**, delete objects under `daily/` after 90 days and under
   `login/` after 3 days. Nothing on the Mac deletes copies, so without these rules they pile up forever. The
   rules also run if uploads stop: 90 days is your time to notice, so [check](#check-it) every month.
3. Optional: under **Settings > Bucket lock rules**, lock `daily/` for 30 days. Until then nobody can delete or
   replace a daily copy, not even someone who breaks into the Mac and steals its R2 key.
4. **R2 > Manage API tokens > Create.** Permission **Object Read & Write**, applied to **this bucket only**.
   Keep the page open: it shows the access key ID and the secret once.

Then on the Mac:

```bash
bash /usr/local/daybreak/deploy/mac-install.sh offsite
```

It asks for the bucket name, account ID, access key ID and secret. The first time, it shows your **recovery
key** and has you copy it back from your password manager: until you do, the key isn't kept. Then it uploads a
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

`status` lists what is in the bucket now, warns if there is no daily copy from the last 48 hours, and shows the
latest upload of each kind that failed. Only a [restore](#restore-from-r2) proves that a copy opens.

```bash
sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/offsite.py status
grep -h "Off-Mac copy failed" /Library/Logs/Daybreak/*.err.log* | sort | tail -n 3
```

### Restore from R2

This works on any Mac or Linux computer with Python 3.9+ and `openssl`, from a clone of this repository. It asks
for the R2 settings and the recovery key, never overwrites a file, and ends with SQLite's integrity check. Like
uploads, it leaves at least 5 GB free on the disk. It refuses a copy that was changed or renamed, and shows when
the copy was made. **Read that date**: someone with access to the bucket can't forge a copy, but could remove the
newest ones.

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

3. Set `backup="from-r2.sqlite3"` and paste the command under [Restore](#restore). Once the app works, delete
   `from-r2.sqlite3` too, with the other files it names.
4. Run `mac-install.sh offsite` again. It makes a **new** recovery key. Save it, and keep the old one until the
   old copies have expired.

Try a restore now and then: a backup nobody has opened is only a hope.

### Storage and cost

R2's free allowance is 10 GB and 1 million uploads a month. This makes at most about 3,000 uploads a month. The
table assumes the two expiry rules above (they can run a day late) and that a copy is half the database's size:

| Database | Quiet: 5 login copies a day | Most possible: 96 a day |
|---|---|---|
| 1 MB | 0.06 GB | 0.2 GB |
| 10 MB | 0.6 GB | 2.4 GB |
| 50 MB | 3 GB | 12 GB |
| 300 MB | 17 GB | 71 GB |

Past 10 GB, R2 charges about $0.015 per GB a month. To use less, shorten the `login/` rule first. `list` shows
the real size of each copy. One upload holds up to 4.9 GB.

### Deleted accounts

A deleted account stays inside the encrypted copies made before the deletion until they expire: up to about 91
days with the rules above. If you restore an older copy, delete the account again.

## Uninstall

```bash
launchctl bootout system/com.daybreak.cloudflared
launchctl bootout system/com.daybreak.server
launchctl bootout system/com.daybreak.backup
rm /Library/LaunchDaemons/com.daybreak.cloudflared.plist /Library/LaunchDaemons/com.daybreak.server.plist /Library/LaunchDaemons/com.daybreak.backup.plist
rm -rf /usr/local/daybreak
```

This keeps the data, logs, and the `_daybreak` account and group that own them. Copies in R2 stay until they
expire, or until you empty the bucket in the dashboard. To delete the rest too, for good:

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
