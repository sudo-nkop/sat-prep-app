# Deploying Daybreak

The cheap setup, with nothing to pay for except the domain:

```
students ──► https://<domain>          GitHub Pages (free): the app, works offline
         └─► https://api.<domain>      Cloudflare Tunnel (free) ──► Mac at home: server/app.py + SQLite
you ──ssh over Tailscale──► Mac         deploys and admin (deploy-mac.sh)
```

The app is static and caches itself for offline use, so it keeps working when the Mac
is off or asleep. Only account sync and error reports need the server: reports wait in
a queue on the student's device and send themselves once the API answers again.

## Cost

| Item | Cost |
|---|---|
| Domain (a `.com` at Cloudflare Registrar, sold at cost) | about $10 to $11 a year |
| GitHub Pages hosting and HTTPS | $0 |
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

### 1. Buy the domain

- [ ] Create a free Cloudflare account and buy the domain under **Domain Registration > Register Domains**. Cloudflare sells at cost (a `.com` is roughly $10 to $11 a year) and its DNS is then already set up for the tunnel.
- [ ] (A domain bought elsewhere also works: add it to Cloudflare as a site on the Free plan and change the nameservers at your registrar.)

### 2. Front end on GitHub Pages with your domain

The `deploy-pages.yml` workflow publishes `www/` to the `gh-pages` branch on every merge to `main`.

- [ ] Tell Pages the domain. Either add the `cname` input to the peaceiris step in `.github/workflows/deploy-pages.yml`:

  ```yaml
      - name: Deploy www/ to gh-pages
        uses: peaceiris/actions-gh-pages@v4
        with:
          github_token: ${{ secrets.GITHUB_TOKEN }}
          publish_dir: ./www
          force_orphan: false
          # cname: example.com        # <- your domain, uncomment
  ```

  or commit a file `www/CNAME` whose only line is your domain. Use one, not both.
- [ ] Repo **Settings > Pages**: set the custom domain to the same name; tick **Enforce HTTPS** once the certificate is issued (can take up to an hour).
- [ ] In Cloudflare **DNS** for the domain, add (Proxy status **DNS only**, grey cloud, so GitHub can issue the certificate):

  | Type | Name | Content |
  |---|---|---|
  | A | `@` | `185.199.108.153` |
  | A | `@` | `185.199.109.153` |
  | A | `@` | `185.199.110.153` |
  | A | `@` | `185.199.111.153` |
  | CNAME | `www` | `<github-user>.github.io` |

  (These are GitHub's published Pages addresses; check GitHub's "Managing a custom domain" page if they've changed.)
- [ ] Optional: verify the domain under your GitHub account's Settings > Pages to stop anyone else claiming it.

### 3. API on the Mac

From your laptop, in this repo:

```bash
deploy/deploy-mac.sh <you>@<mac-name> --tunnel api.<your-domain>
```

That:

1. checks SSH, macOS and `/usr/bin/python3`;
2. rsyncs the repo to `~/daybreak` on the Mac (the database lives elsewhere, so it is never overwritten);
3. creates `~/.config/daybreak/env` (mode 600) with a random `ADMIN_TOKEN`, if it doesn't exist;
4. installs and (re)loads the LaunchAgent `~/Library/LaunchAgents/com.daybreak.server.plist`
   (KeepAlive, logs in `~/Library/Logs/daybreak/`) and waits for `/api/health`;
5. with `--tunnel`: installs `cloudflared` (Homebrew if present, otherwise the official binary into `~/bin`),
   runs `cloudflared tunnel login` (open the printed link, pick your domain),
   `cloudflared tunnel create daybreak`, `cloudflared tunnel route dns daybreak api.<your-domain>`,
   writes `~/.cloudflared/daybreak.yml` from `deploy/cloudflared/config.yml`, and loads a second
   LaunchAgent `com.daybreak.cloudflared` next to the server.

Later deploys don't need `--tunnel`; they re-sync the code and reload both agents:

```bash
deploy/deploy-mac.sh <you>@<mac-name>
```

- [ ] `curl https://api.<your-domain>/api/health` from your laptop returns `{"ok":true,...}`.

Setting up the tunnel by hand instead (on the Mac):

```bash
brew install cloudflared                 # or the official binary from Cloudflare's GitHub releases
cloudflared tunnel login
cloudflared tunnel create daybreak       # prints the tunnel id, writes ~/.cloudflared/<id>.json
cloudflared tunnel route dns daybreak api.<your-domain>
# copy deploy/cloudflared/config.yml to ~/.cloudflared/daybreak.yml and fill in the placeholders
cloudflared tunnel --config ~/.cloudflared/daybreak.yml run    # test; then use the LaunchAgent
```

### 4. Connect the two

- [ ] `www/config.js`: `apiBase: 'https://api.<your-domain>'`. Merge to `main`.
- [ ] On the Mac, in `~/.config/daybreak/env`:

  ```
  ALLOWED_ORIGINS=https://<your-domain>,https://www.<your-domain>
  ```

  then re-run `deploy/deploy-mac.sh <you>@<mac-name>` (or `launchctl kickstart -k gui/$(id -u)/com.daybreak.server` on the Mac).
- [ ] On your phone: open `https://<your-domain>`, Settings > Account, create an account, answer a question, Sync now.
- [ ] Report a question (⚑ Report in a quiz), then list reports:

  ```bash
  ssh <you>@<mac-name> '/usr/bin/python3 ~/daybreak/server/app.py --env-file ~/.config/daybreak/env reports'
  # or over HTTPS from anywhere:
  curl -H "Authorization: Bearer <ADMIN_TOKEN>" https://api.<your-domain>/api/admin/reports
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
The Mac server also serves the app itself, so students can use that address directly
(`apiBase: ''` works there), or keep the front end on GitHub Pages with
`apiBase: 'https://<mac-name>.<tailnet>.ts.net'` and that origin's Pages URL in `ALLOWED_ORIGINS`.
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
