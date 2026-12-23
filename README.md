# Daybreak

SAT prep, one day at a time. Daybreak is a Digital SAT practice app that runs in any browser, installs on a phone as a PWA, and works offline once it has loaded. Every question has its own explanation for each wrong answer.

What it does:

- Practice sets by section, skill and difficulty, with explanations
- Timed sections and full adaptive practice tests with an estimated score range
- A weak-topic report and short drills on those skills
- A countdown plan that sets a daily load up to your test date
- Optional accounts that save progress and merge it across devices
- An in-app "Report a problem" sheet that works offline and sends later

SAT® is a trademark registered by the College Board, which is not affiliated with, and does not endorse, this product.

## Layout

```
www/            the app, served as-is (no build step)
  index.html    every screen
  app.js        core logic; www/js/*.js holds one module per feature
  styles.css    theme tokens; www/css/*.css per feature
  config.js     apiBase, app name, version
  landing.html  public landing page that links into the app
  data/         questions.json (generated) and skills.json
content/        question sources and CONTENT_SPEC.md
scripts/        build_bank.py and check_questions.py
server/         optional Python API (accounts, sync, reports), stdlib only
deploy/         running the API on a Mac behind a Cloudflare Tunnel
workers/        static hosting on Cloudflare; the accounts API on Workers + D1
docs/           V2_ARCHITECTURE.md
```

## Run it locally

Static app only, no accounts:

```bash
bash run-laptop.sh
```

App plus the API, so accounts, sync and reports work:

```bash
python3 server/app.py           # http://127.0.0.1:8765
```

`www/config.js` points at the production API; to use accounts locally, set `apiBase` to `''` while you work (don't commit that). Run the server tests with `python3 -m unittest discover -s server`. The server needs Python 3.8 or newer and nothing from pip. See `server/README.md` for settings and `server/API.md` for the full HTTP contract.

## Deployment

- `sat.constantinodev.com`: a Cloudflare Worker serves `www/`, static files only.
- `sat-api.constantinodev.com`: for now the API is a second Cloudflare Worker with a D1 database (`workers/README.md`). Later it moves to the owner's Mac behind a free Cloudflare Tunnel (`deploy/README.md`). On the Mac, encrypted backup copies can also go to Cloudflare R2; that is off until you set it up.
- On the Mac, `deploy/mac-install.sh` installs the server and the tunnel as LaunchDaemons under an unprivileged account.

If the Mac is off, the app still works. People can practice, and their progress and reports wait on the device until the API is back. Steps are in `deploy/README.md`.

## Questions

Edit questions in `content/`, never in `www/data/questions.json`, then run:

```bash
python3 scripts/build_bank.py && python3 scripts/check_questions.py
```

The format and quality bar are in `content/CONTENT_SPEC.md`. In an explanation, cite a choice as `[[A]]` to `[[D]]`; choices are shuffled at runtime. After changing `app.js`, `styles.css` or `questions.json`, bump `CACHE` in `www/sw.js` so installed copies update.

People can also load their own questions from Settings, under "Advanced: import your own questions". Those stay on their device.

## Android

The PWA is the easy route: open the site in Chrome on the phone and tap **Install**.

To build an APK instead you need Node 18+, Java 17+ and the Android SDK (`ANDROID_HOME` set). Then:

```bash
bash build-apk.sh
```

It sets up a Capacitor project in `.cap-project/`, copies `www/` in, runs `./gradlew assembleDebug` and leaves `sat-practice-debug.apk` here. [PWABuilder](https://www.pwabuilder.com/) can also package the hosted site into a signed APK without a local SDK.

## Privacy

Without an account, everything stays in the browser's `localStorage`. With one, the server stores the email, a PBKDF2 password hash and a copy of the app's progress data. Settings has a Reset button, and the Account screen can delete the account and everything stored with it.
