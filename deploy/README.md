# Deploying Daybreak

User data (accounts, progress, error reports) lives on the owner's Mac, not in Cloudflare:

```
students ──► https://sat.constantinodev.com       Cloudflare Worker "daybreak": static app only, no database
         └─► https://sat-api.constantinodev.com   Cloudflare Tunnel ──► Mac: server/app.py + SQLite
you ──ssh over Tailscale──► Mac                    deploys and admin (deploy-mac.sh)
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
| Tailscale (Personal plan) for SSH | $0 |
| The server (Python standard library + SQLite on your Mac) | $0 |
| **Total** | **under $15 for the first year** |

Prices are approximate; check them when you buy. No paid services, no paid dependencies.
The Mac's electricity is the only other cost.

## Checklist

### 0. Once, on the Mac

- [ ] Install Tailscale and sign in (the same account as your laptop). `tailscale status` on your laptop should list the Mac.
- [ ] System Settings > General > Sharing > **Remote Login**: on, for your user.
- [ ] From your laptop: `ssh <you>@<mac-name>` works (use the Tailscale name, e.g. `my-mac` with MagicDNS, or its `100.x.y.z` address). Add your SSH key: `ssh-copy-id <you>@<mac-name>`.
- [ ] Command-line tools for `/usr/bin/python3`: on the Mac run `xcode-select --install` and click Install. `deploy-mac.sh` checks for it.
- [ ] Keep it awake: System Settings > Energy (or Battery > Options) > "Prevent automatic sleeping when the display is off"; for a desktop also turn on "Start up automatically after a power failure".
- [ ] For a Mac with no one logged in at the screen: Users & Groups > **Automatically log in as** your user. LaunchAgents start at login, so without this the server won't come back after a reboot until someone logs in.

### 1. Domain

`constantinodev.com` must be a zone in your Cloudflare account, so the tunnel can add its DNS record.

### 2. Front end on Cloudflare

Cloudflare Workers Builds deploys the `daybreak` Worker from `workers/` on every push to `main`
(`npx wrangler deploy`, settings in `workers/wrangler.toml`). It serves `www/` only; `/api/*` is a 404.
The custom domain `sat.constantinodev.com` is attached to the Worker in the dashboard. See
`workers/README.md`.

### 3. API on the Mac

From your laptop, in this repo:

```bash
deploy/deploy-mac.sh <you>@<mac-name> --tunnel sat-api.constantinodev.com
```

That:

1. checks SSH, macOS and `/usr/bin/python3`;
2. rsyncs the repo to `~/daybreak` on the Mac (the database lives elsewhere, so it is never overwritten);
3. creates `~/.config/daybreak/env` (mode 600) with a random `ADMIN_TOKEN`, if it doesn't exist;
4. installs and (re)loads the LaunchAgent `~/Library/LaunchAgents/com.daybreak.server.plist`
   (KeepAlive, logs in `~/Library/Logs/daybreak/`) and waits for `/api/health`;
5. with `--tunnel`: installs `cloudflared` (Homebrew if present, otherwise the official binary into `~/bin`),
   runs `cloudflared tunnel login` (open the printed link, pick `constantinodev.com`),
   `cloudflared tunnel create daybreak`, `cloudflared tunnel route dns daybreak sat-api.constantinodev.com`,
   writes `~/.cloudflared/daybreak.yml` from `deploy/cloudflared/config.yml`, and loads a second
   LaunchAgent `com.daybreak.cloudflared` next to the server.

Later deploys don't need `--tunnel`; they re-sync the code and reload both agents:

```bash
deploy/deploy-mac.sh <you>@<mac-name>
```

- [ ] `curl https://sat-api.constantinodev.com/api/health` from your laptop returns `{"ok":true,...}`.

**Check the DNS record.** If the Mac's `~/.cloudflared/cert.pem` was issued for another domain,
`cloudflared tunnel route dns` creates the record in that other domain (as
`sat-api.constantinodev.com.<other-domain>`). Afterwards, in Cloudflare **DNS** for `constantinodev.com`,
check that `sat-api` is a proxied CNAME to `<tunnel-id>.cfargotunnel.com`.

**Other tunnels on this Mac.** Daybreak uses its own tunnel (`daybreak`), config file
(`~/.cloudflared/daybreak.yml`) and LaunchAgents (`com.daybreak.*`); leave other tunnels and
`cloudflared` services as they are. The script reuses `cert.pem` and an existing tunnel named
`daybreak`, and stops if `sat-api` already has a DNS record pointing elsewhere.

Setting up the tunnel by hand instead (on the Mac):

```bash
brew install cloudflared                 # or the official binary from Cloudflare's GitHub releases
cloudflared tunnel login
cloudflared tunnel create daybreak       # prints the tunnel id, writes ~/.cloudflared/<id>.json
cloudflared tunnel route dns daybreak sat-api.constantinodev.com
# copy deploy/cloudflared/config.yml to ~/.cloudflared/daybreak.yml and fill in the placeholders
cloudflared tunnel --config ~/.cloudflared/daybreak.yml run    # test; then use the LaunchAgent
```

### 4. Connect the two

- [ ] `www/config.js` already has `apiBase: 'https://sat-api.constantinodev.com'`.
- [ ] On the Mac, in `~/.config/daybreak/env`:

  ```
  ALLOWED_ORIGINS=https://sat.constantinodev.com
  ```

  then re-run `deploy/deploy-mac.sh <you>@<mac-name>` (or `launchctl kickstart -k gui/$(id -u)/com.daybreak.server` on the Mac).
  The LaunchAgent already sets `TRUST_PROXY=1`, so rate limits see each student's own address.
- [ ] On your phone: open `https://sat.constantinodev.com`, Settings > Account, create an account, answer a question, Sync now.
- [ ] Report a question (⚑ Report in a quiz), then list reports:

  ```bash
  ssh <you>@<mac-name> '/usr/bin/python3 ~/daybreak/server/app.py --env-file ~/.config/daybreak/env reports'
  # or over HTTPS from anywhere:
  curl -H "Authorization: Bearer <ADMIN_TOKEN>" https://sat-api.constantinodev.com/api/admin/reports
  ```

### 5. Back up the database

All accounts, progress and reports are in one SQLite file:
`~/Library/Application Support/Daybreak/daybreak.sqlite3`.

- [ ] Take a snapshot and copy it to your laptop (safe while the server runs; uses SQLite's backup API):

  ```bash
  deploy/backup.sh <you>@<mac-name> ~/daybreak-backups
  ```

  It keeps the 14 newest snapshots on the Mac in `~/Library/Application Support/Daybreak/backups/`.
- [ ] Run it weekly (a reminder, or a cron job on your laptop: `0 9 * * 1 /path/to/repo/deploy/backup.sh <you>@<mac-name> ~/daybreak-backups`).
- [ ] Time Machine on the Mac also covers the file. To restore: stop the server
  (`launchctl bootout gui/$(id -u)/com.daybreak.server`), copy a snapshot over `daybreak.sqlite3`,
  delete any `daybreak.sqlite3-wal`/`-shm` next to it, and re-run `deploy-mac.sh`.

## Fallback with no domain: Tailscale Funnel

Funnel gives the Mac a public HTTPS address at `https://<mac-name>.<tailnet>.ts.net` for $0.
It can't use a custom domain, which is why the main setup uses Cloudflare Tunnel.

```bash
deploy/deploy-mac.sh <you>@<mac-name> --funnel
```

or on the Mac: `tailscale funnel --bg 8765` (allow Funnel for the machine in the Tailscale admin
console first; with the App Store app the CLI is `/Applications/Tailscale.app/Contents/MacOS/Tailscale`).
If the Mac already uses Funnel or Serve for something else, check `tailscale funnel status` first.
Set `apiBase` to `'https://<mac-name>.<tailnet>.ts.net'` and keep the app's origin in `ALLOWED_ORIGINS`.
For testing inside your tailnet only, `tailscale serve --bg 8765` gives HTTPS without making it public.

## Day-to-day

| Task | Command (on the Mac unless noted) |
|---|---|
| Deploy new code (laptop) | `deploy/deploy-mac.sh <you>@<mac-name>` |
| Server logs | `tail -f ~/Library/Logs/daybreak/server.err.log` |
| Tunnel logs | `tail -f ~/Library/Logs/daybreak/cloudflared.err.log` |
| Restart server | `launchctl kickstart -k gui/$(id -u)/com.daybreak.server` |
| Stop server | `launchctl bootout gui/$(id -u)/com.daybreak.server` |
| List open reports | `/usr/bin/python3 ~/daybreak/server/app.py --env-file ~/.config/daybreak/env reports` |
| Mark report done | `... app.py --env-file ~/.config/daybreak/env resolve <id>` |
| Reset a student's password | `... app.py --env-file ~/.config/daybreak/env reset-password <email>` |

If nobody is logged in at the Mac's screen, replace `gui/$(id -u)` with `user/$(id -u)`.
