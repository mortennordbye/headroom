<div align="center">

<img src="public/icon-512.png" alt="" width="112" height="112">

# Headroom

### Budgets · Assets · Investments · Loan modeling

[![React](https://img.shields.io/badge/React-19-c9a24a?style=flat-square&labelColor=463c1f&logo=react&logoColor=white)](https://react.dev/) [![TypeScript](https://img.shields.io/badge/TypeScript-463c1f?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/) [![Vite](https://img.shields.io/badge/Vite-463c1f?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/) [![Docker](https://img.shields.io/badge/Docker-463c1f?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/) [![SQLite](https://img.shields.io/badge/SQLite-463c1f?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)<br>
[![CI](https://img.shields.io/github/actions/workflow/status/mortennordbye/headroom/build.yml?branch=main&style=flat-square&labelColor=463c1f&label=ci)](https://github.com/mortennordbye/headroom/actions/workflows/build.yml) [![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/mortennordbye/headroom?style=flat-square&labelColor=463c1f&label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/mortennordbye/headroom)<br>
[![License](https://img.shields.io/github/license/mortennordbye/headroom?style=flat-square&labelColor=463c1f&color=c9a24a)](LICENSE) [![Last Commit](https://img.shields.io/github/last-commit/mortennordbye/headroom?style=flat-square&labelColor=463c1f&color=c9a24a)](https://github.com/mortennordbye/headroom/commits/main) [![Issues](https://img.shields.io/github/issues/mortennordbye/headroom?style=flat-square&labelColor=463c1f&color=c9a24a)](https://github.com/mortennordbye/headroom/issues) [![Stars](https://img.shields.io/github/stars/mortennordbye/headroom?style=flat-square&labelColor=463c1f&color=c9a24a)](https://github.com/mortennordbye/headroom/stargazers)

### [**Try the live demo → headroom.nordbye.it**](https://headroom.nordbye.it)

Fictional numbers, nothing to sign up for. Click through everything — your
changes stay in your own browser and are never saved. See
[Public demo mode](#public-demo-mode) for how it is locked down.

Why I built it and how it runs on Kubernetes: [the write-up on nordbye.it](https://nordbye.it/blog/headroom/).

A self-hosted personal finance tracker. Track monthly budgets, manage assets and investments, model housing loans, and get smart spending recommendations. All data is stored server-side in a SQLite database via Docker — zero browser storage. Norwegian is natively supported.

| Dashboard | Budget |
|-----------|--------|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Budget](docs/screenshots/budget.png) |

![Net worth](docs/screenshots/assets.png)
</div>

## Features

Track monthly budgets with variable-income support, fixed expenses, a daily transaction log, and a spend/invest split that adapts automatically to your income history. The dashboard gives a live view of total equity, budget health, asset allocation, and a running net worth chart.

Payments you make for your employer can be marked as outlays («Utlegg for arbeidsgiver»): they leave your spending and the savings rate, and wait in an «Utlegg» box on the Budget page until you mark them refunded. An outlay can be refunded in part: the rest stays in the box, or counts as ordinary spending when your employer does not cover it («Dekkes ikke»). A refund counts in the month of your last payday, since it came with that salary. When that month's income comes from an imported payslip, the refunded total is taken out of the payslip's net, because the net includes the refund (a refund that came as its own deposit that month is not taken out twice). Income you typed yourself, or the salary estimate, is not changed.

Assets covers your investment portfolio, property equity, crypto, and cash reserves with tax-aware calculations and a 15-year growth projection. The loan calculator handles first-time buyer, homeowner, and buy-and-sell scenarios with full amortization schedules and tax benefit calculations. Supports NOK, USD, or any custom currency, and ships with full Norwegian and English translations.

## How to run it

Three ways to run Headroom. All of them keep your data on your own machine, with nothing in the
cloud and no account to create. Pick one:

| | Best for | What you need |
|---|---|---|
| **[A. Download the app](#a-download-the-app)** | Anyone who just wants to use it | A Mac or Windows PC |
| **[B. Docker](#b-docker)** | Keeping it always-on, on a laptop, server or NAS | Docker |
| **[C. Build it yourself](#c-build-it-yourself)** | Changing the code, or preferring not to run a binary someone else built | Node 26 and git |

They are the same application. The desktop app runs the same server, the same SQLite database and
the same backups as the container, only wrapped so it starts on its own.

## A. Download the app

Download it from the [latest release](https://github.com/mortennordbye/headroom/releases/latest)
and open it like any other program. No Docker, no terminal.

| Your computer | File to download |
|---|---|
| Mac with Apple chip (M1 and newer) | `Headroom-<version>-arm64.dmg` |
| Mac with Intel chip | `Headroom-<version>-x64.dmg` |
| Windows | `Headroom-Setup-<version>.exe` |

On a Mac you can use [Homebrew](https://brew.sh) instead. It picks the right file for your chip:

```bash
brew install --cask mortennordbye/tap/headroom-finance
```

Use that full name. Plain `headroom` in Homebrew is a different app, and upgrading it replaces this
one. Its cleanup also deletes the folder that holds this app's data, so never run
`brew uninstall --zap headroom`.

Not sure which Mac you have? Click the Apple menu, then **About This Mac**. If the Chip line says
Apple, take the arm64 file.

### Installing

**macOS** — open the `.dmg` and drag Headroom into the Applications folder, then eject the disk
image. With Homebrew there is nothing more to do here.

**Windows** — run the `.exe`. It installs for your user only, so it does not ask for an
administrator password, and it adds a Start menu and desktop shortcut.

### The first time you open it, your computer will warn you

The app is not signed with a paid developer certificate, so neither system recognises who published
it. The warning is about an unknown publisher, not about anything found in the app. You have to
tell your computer once that you meant to open it:

**Windows** — "Windows protected your PC" → click **More info** → **Run anyway**.

**macOS (Sequoia / macOS 15 and newer)** — double-click Headroom. macOS refuses and offers only
**Done**. Click it, then go to **System Settings → Privacy & Security**, scroll to the Security
section where it says Headroom was blocked, and click **Open Anyway**. Confirm with Touch ID or
your password. (On macOS 14 and older you can instead right-click the app and choose **Open**.
Apple removed that shortcut for unsigned apps in macOS 15.)

After that it opens by double-clicking like anything else, though the warning can come back after
you install an update. Installing with Homebrew does not avoid this warning, because Homebrew marks
the app the same way a browser does.

Want to check the file is the one CI built before you run it? Every release also carries a
`SHA256SUMS.txt`. Compare it against your download with `sha256sum -c SHA256SUMS.txt` (macOS:
`shasum -a 256 -c`), or on Windows `Get-FileHash Headroom-Setup-<version>.exe` in PowerShell.

Would rather not click past a security warning at all? [Build it yourself](#c-build-it-yourself).
An app compiled on your own machine never triggers it.

Your data is stored on your own computer and never leaves it:

- **macOS** — `~/Library/Application Support/Headroom/data`
- **Windows** — `%APPDATA%\Headroom\data`

That folder also gets the same automatic daily backups as the Docker version (see
[Backups](#backups)). To move to a new version, download the new file and install over the old one.
Your data is in a separate folder, so it is untouched.

## B. Docker

The way to run it always-on, or on a machine that isn't a Mac or Windows PC. All you need is Docker:

- **macOS / Windows** — [Docker Desktop](https://www.docker.com/products/docker-desktop/) (free).
- **Linux** — [Docker Engine](https://docs.docker.com/engine/install/).

```bash
docker run -d \
  --name headroom \
  -p 127.0.0.1:8080:3001 \
  -v headroom_data:/data \
  --restart unless-stopped \
  ghcr.io/mortennordbye/headroom:latest
```

Open **http://localhost:8080** and you're done — **no config files, no environment variables required.**

- The `--restart unless-stopped` flag means it comes back automatically after you reboot, so it's always there when you open the browser.
- Everything you enter is saved in the **`headroom_data`** volume on your machine. It survives restarts, reboots, and updates (see [Updating](#updating) and [Data persistence](#data-persistence)).

**Later, want it on a home server or another device?** Change the port binding (`-p 8080:3001` for all interfaces, or map it into a reverse proxy) — nothing else changes. Read [Security](#security) first: there's no login, so don't expose it to the open internet without a proxy or VPN in front.

## C. Build it yourself

Nothing here is a black box. Both the container image and the desktop installers are ordinary
builds you can reproduce with the same commands CI runs.

**As a container** (also needs [just](https://just.systems/), for example `brew install just`; without it, run `docker compose up --build -d`):

```bash
git clone https://github.com/mortennordbye/headroom.git
cd headroom
just build              # builds the image and starts it on http://localhost:8080
```

**As a Mac or Windows app** (needs [Node 26](https://nodejs.org/)):

```bash
git clone https://github.com/mortennordbye/headroom.git
cd headroom
npm install
npm run build           # builds the frontend

cd desktop
npm install             # also rebuilds the SQLite binding for Electron
npm run dist            # installer lands in desktop/release/
```

`npm run dist` builds for the machine you are on. It packages the server and the frontend into the
app, then checks that they really are inside it (`npm run verify`, which the build runs for you).

Worth knowing: an app you built yourself **does not show the unidentified-developer warning**. That
warning is triggered by the quarantine flag your browser attaches to a download, and a file you
built locally never has one. If the warning is what puts you off the release download, building it
yourself sidesteps it entirely.

For how the wrapper works and how releases are cut, see [`desktop/README.md`](desktop/README.md).

## Updating

New versions never touch your data. To move to a newer version:

**The desktop app (A), installed with Homebrew:** run `brew update && brew upgrade --cask headroom-finance`.

**Moving a downloaded desktop app to Homebrew:** quit Headroom, then run the command below. It replaces
the app in Applications, and your data stays where it is in a separate folder. You will likely need to
click **Open Anyway** again the next time you open it. After that, update with the upgrade command above
and ignore the app's own new-version notice.

```bash
brew install --cask --force mortennordbye/tap/headroom-finance
```

**The desktop app (A), installed from a download:** it tells you. On launch it checks whether a newer release exists and, if so,
offers to open the download page — or to skip that version and stop asking about it. You can also
just download the new installer from the
[latest release](https://github.com/mortennordbye/headroom/releases/latest) yourself. Either way,
install it over the old one: your data sits in a separate folder, so it carries over untouched.

The check asks GitHub for the latest release number and nothing else — it sends no data about you and
nothing about your finances. If it cannot reach GitHub it stays quiet.

**Docker (B) — pre-built image:**

```bash
docker pull ghcr.io/mortennordbye/headroom:latest   # get the new version
docker rm -f headroom                                # remove the old container (NOT the volume)
docker run -d \
  --name headroom \
  -p 127.0.0.1:8080:3001 \
  -v headroom_data:/data \
  --restart unless-stopped \
  ghcr.io/mortennordbye/headroom:latest              # start the new one, same volume
```

**From source (C):**

```bash
git pull
just build
```

Because you re-attach the same `-v headroom_data:/data` volume, or reuse the same Docker Compose volume via `just build`, **all your budgets, transactions, and settings carry over untouched.** Only `docker compose down -v` or deleting the volume by hand ever removes data.

> **Tip:** before a big update, it costs nothing to take a snapshot first — `just backup`, or **Settings → Export** in the app (see [Data persistence](#data-persistence)).

> **Pinning to a specific version (and rolling back).** `:latest` always moves to the newest build. Every CI build is *also* published under an **immutable `sha-<short-commit>` tag** — e.g. `ghcr.io/mortennordbye/headroom:sha-0112d73`. Pin to one for a reproducible deploy, and if an update misbehaves just start the previous `sha-` tag again (same volume, your data is untouched): swap `:latest` for `:sha-<short>` in the `docker run`/`docker pull` commands above. Browse the available tags on the [package page](https://github.com/mortennordbye/headroom/pkgs/container/headroom).

> **Browser shows an old version after updating?** The app is a PWA and caches itself. Accept the "new version available" prompt, or hard-reload (Cmd/Ctrl+Shift+R). Your data is unaffected — this is only the UI cache.

## Commands

| Command | Description |
|---------|-------------|
| `just build` | Build image and start (also rebuilds if already running) |
| `just up` | Start without rebuilding |
| `just down` | Stop all containers |
| `just restart` | Restart without rebuilding |
| `just backup` | Copy the SQLite database to `./backups/` (timestamped) |
| `just mcp-install` | Register the [AI access (MCP)](#ai-access-mcp) server with Claude Code |

## Local development (without Docker)

_For contributors hacking on the code — if you just want to **use** Headroom on your laptop, use [How to run it](#how-to-run-it) above instead._

For iterating on the frontend you can run the API and Vite dev server directly:

```bash
npm install
npm run build:server          # bundle the monthly work the server runs each morning
node server/index.js          # API on :3001 (writes to ./data)
npm run dev                   # Vite on :5173, proxies /api → :3001
just seed-local               # optional: seed ./data with demo data
```

`npm test` runs the Vitest suite; `npm run lint` runs ESLint. `npm run test:e2e` builds the app and runs the Playwright smoke tests in `e2e/` against a throwaway server and data directory (run `npx playwright install chromium` once first).

## AI access (MCP)

Headroom ships a local [Model Context Protocol](https://modelcontextprotocol.io) server
(`mcp/`) that lets an AI assistant (Claude Desktop, Claude Code, …) read your financial
data, compute insights, and make guarded changes. It runs on **your machine over stdio**
and talks to the running app's local API — nothing is exposed to the network.

- **Numbers match the app** — the tools reuse Headroom's own tested `src/lib` math.
- **Writes are safe** — every change goes through the same `/api/data` guards as the UI
  (validation, optimistic-concurrency `rev`, whole-blob preserve) and touches exactly one
  slice, so it can't quietly drop the rest of your data.

Set it up (with the app running via `just up`):

```bash
just mcp-install                 # registers it with Claude Code (this project)
# override the app URL if needed:
just HEADROOM_URL=http://localhost:3001 mcp-install
```

Then restart Claude Code and ask it something like *"give me a financial overview"* or
*"where can I improve my budget?"*. For Claude Desktop, or the full tool list and env
options, see [`mcp/README.md`](mcp/README.md). Remove it with `just mcp-uninstall`.

If the app has the [optional password](#optional-password) enabled, set
`HEADROOM_PASSWORD` in the MCP server's env so it can authenticate.

## Security

Headroom has **no login by default** (there's an [optional password](#optional-password) below) — it's built for single-user self-hosting, and anyone who can reach the port can otherwise read and overwrite your entire financial picture. So there are exactly **two safe ways to run it:**

1. **Local only (default).** The port binds to `127.0.0.1` (loopback), so the app is reachable only from the machine it runs on. This is the recommended setup for a laptop.
2. **In a locked-down homelab, reached over a private tunnel.** Host it on a home server and get to it through **WireGuard**, **Tailscale**, or a VPN — nothing is exposed to the public internet, and only your own devices (including your phone) can reach it.

**Do not put it directly on the open internet.** If you want it reachable from a browser without a VPN, it must sit behind a reverse proxy (nginx, Caddy, Traefik) that adds authentication (basic auth or an SSO/identity layer) — and ideally HTTPS.

Only change the port binding to `0.0.0.0` (all interfaces) if you understand that this exposes unauthenticated access to everyone who can reach that network.

**Host names (DNS rebinding guard):** a web page can point a host name it controls at `127.0.0.1` and then read the app as if it were that page. To stop this, the app checks the `Host` header of each request:

- `localhost`, `127.0.0.1`, `[::1]` and any IP address are always served, on any port.
- Any other host name is refused with status `421` while the password is off. To use one, add it to `ALLOWED_HOSTS` (see [Configuration](#configuration)), for example `ALLOWED_HOSTS=finance.example.com`.
- While the [password](#optional-password) is on and `ALLOWED_HOSTS` is not set, every host name is served, so an instance behind a reverse proxy with a password keeps working with no new settings. Turning the password off from such a host name is refused until that name is in `ALLOWED_HOSTS`, so you can't lock yourself out.
- **Upgrade note:** an instance reached by a host name with the password off and no `ALLOWED_HOSTS` now gets `421` until you set `ALLOWED_HOSTS` to that name and restart. The `421` answer says which name to add.
- **Upgrade note:** `POST /api/bank/sync` now needs an `X-Headroom-Source` header (any value). A cron job that calls it with `curl` needs `-H 'X-Headroom-Source: cron'`, or it gets `403`.
- When `ALLOWED_HOSTS` is set, only the loopback names, IP addresses and the names in the list are served, with or without the password. The desktop app sets it to `127.0.0.1`.

### Optional password

A single shared password can gate the app (single-user, so it's one password — not user accounts). **Off by default.** Two ways to turn it on:

- **In the app:** Settings → **Access** → set a password. Stored only as a `scrypt` hash.
- **Via environment:** set `AUTH_PASSWORD` (e.g. a Kubernetes Secret). This forces auth on and takes precedence over the in-app setting, which then shows as "managed by server". Unset it to hand control back to the app.

Sessions last 90 days (an httpOnly cookie). The database keeps only a hash of each session token, so a backup file does not hold a working cookie. A new password (in the app, or a changed `AUTH_PASSWORD` at the next start) ends all sessions, so every device logs in again. Failed logins are limited to 10 per client IP address and 30 in all per 15 minutes; a successful login does not count. Behind a reverse proxy, set `TRUST_PROXY` so the app sees the real address, and make sure the app port is reachable only through that proxy. Health checks (`/healthz`) stay open. This gates the app's API — it is **not** a substitute for the reverse-proxy / VPN options above, and a password sent over plain `http://` on an untrusted network is weak, so only rely on it behind HTTPS. If you forget the password: unset `AUTH_PASSWORD`, or clear the `auth_config` row in the SQLite DB (or delete the DB to start fresh).

## Use it on your phone

Headroom has a full mobile layout and is a **PWA (installable web app)** — you can add it to your phone's home screen and it opens fullscreen with its own icon, just like a native app. There's nothing to install from an app store.

**This only works if your phone can reach the server.** That rules out the laptop-only setup (`localhost` is just the laptop) — you need the **homelab + private tunnel** option from [Security](#security): host it on a home server and connect your phone over **WireGuard** or **Tailscale** first. Then open the app's address (e.g. `http://headroom.local` or the server's IP) on the phone. A host name such as `headroom.local` needs `ALLOWED_HOSTS=headroom.local` on the server; the server's IP works as is.

**iPhone / iPad (Safari)** — iOS only installs web apps from Safari, not Chrome:

1. Connect your WireGuard/Tailscale tunnel so the phone can reach the server.
2. Open the app's URL in **Safari**.
3. Tap the **Share** button (the square with an upward arrow).
4. Scroll down and tap **Add to Home Screen**.
5. Keep the name "Headroom", tap **Add**.

It now sits on your home screen and launches fullscreen in the mobile view.

**Android (Chrome):** open the URL, tap the **⋮** menu → **Install app** / **Add to Home screen**.

> **HTTPS recommended.** For the full PWA experience — offline app-shell caching and the "new version" update prompt — serve it over HTTPS (a reverse proxy with a certificate, or Tailscale's HTTPS). Over plain `http://`, iOS still lets you Add to Home Screen, but the service worker (offline caching) won't register.

## Configuration

All optional — the defaults are sensible and nothing needs to be set.

| Env var | Default | Purpose |
|---------|---------|---------|
| `DATA_DIR` | `/data` (in Docker) | Where the SQLite database is stored. |
| `PORT` | `3001` | Port the server listens on inside the container. |
| `BIND_HOST` | _(unset — all interfaces)_ | Address to bind to. The desktop app sets `127.0.0.1`; in Docker the loopback restriction comes from the port mapping instead. |
| `ALLOWED_HOSTS` | _(unset)_ | Comma-separated host names to serve in addition to `localhost`, `127.0.0.1`, `[::1]` and IP addresses, e.g. `finance.example.com`. When unset, other host names get `421` while the password is off, and are served while it is on. See [Security](#security). |
| `AUTH_PASSWORD` | _(unset — auth off)_ | When set, forces the [optional password](#optional-password) on with this password, overriding the in-app Settings toggle. |
| `MONTHLY_WORK_DAILY` | `1` | The server runs the monthly work once a day from 05:00 local time (the image sets `TZ=Europe/Oslo`): it categorizes bank rows, posts this month's automatic transfers and saves the month's snapshots, as the app does when it opens. With automation off in Settings it posts nothing but still categorizes and saves snapshots. Missed months still wait for you. Set `0` to turn it off. |
| `DEMO_MODE` | _(unset — off)_ | Set to `1` to run this instance as a [public read-only demo](#public-demo-mode). |
| `TRUST_PROXY` | _(unset)_ | The reverse proxy in front of the app, preferably as its IP or CIDR (`10.0.0.0/8`, comma-separated for several), or as a hop count from `1` to `10`. Lets the per-client rate limits (failed logins, and every API call in demo mode) see the real client IP from `X-Forwarded-For`. When unset, forwarded headers are ignored. Set it only when the app port is reachable through that proxy alone: a client that can reach the port directly can send any `X-Forwarded-For`. Outside demo mode a bad value is ignored with a warning. |

## Public demo mode

**A live one runs at [headroom.nordbye.it](https://headroom.nordbye.it).**

`DEMO_MODE=1` turns an instance into a public showcase — something you can link
from a blog post and let strangers click through, without them reaching any real
data or leaving anything behind.

The demo is filled from `src/lib/demoData.ts`, a fictional dataset built to
exercise the whole app rather than just render non-empty: an 11-year career
across three employers with raises, promotions and a job change; bonuses,
overtime and hours-worked history; imported payslips for the recent months
alongside tax-estimated older ones; roughly six months of categorised
transactions across two accounts, with categorisation, label and transfer rules
applied; budgets that sit both under and over; property, second-home scenarios,
pension, debts and goals. Transaction dates are relative to the day you open it,
so the current month is always populated and nothing is ever dated in the future.

What changes:

- **The API is closed to writes.** Every non-GET request under `/api/` is refused
  with `403`, and the whole `/api/bank/*` namespace is refused outright (its GETs
  aren't safe reads — one proxies to Enable Banking on the instance's own
  credentials, another completes a bank link). This is enforced server-side in
  `server/demo.js`, so it holds no matter what a client sends.
- **Each visitor gets their own sandbox.** The app detects demo mode at boot (via
  `GET /api/config`) and fills itself with the fictional dataset in
  `src/lib/demoData.ts`, generated in the browser. It never fetches or posts
  `/api/data`. Visitors can edit anything; their changes stay in their own tab and
  disappear on reload. No visitor can affect what another sees.
- **The UI drops what doesn't apply.** No exit-demo button (there is no real data
  behind it), no password settings, no restore points, no SQLite-backup restore,
  no "delete all data". A "Reset sample data" button puts the dataset back.
- **The API rate limit is per visitor IP** instead of one shared bucket. Behind
  a reverse proxy, set `TRUST_PROXY` to that proxy (hop count or IPs/CIDRs) so the
  limit keys on the real client address; without it the socket address is used
  and `X-Forwarded-For` is ignored, so every visitor shares the proxy's bucket.
  Prefer the proxy's exact IP (or the compose network's own subnet) over a hop
  count or a broad range: whatever `TRUST_PROXY` matches may set its own
  `X-Forwarded-For`. A hop count trusts anything that connects directly, and a
  wide range like Docker's `172.16.0.0/12` also covers the bridge gateway that
  published-port traffic can arrive from. Either way, keep the container port
  reachable only through the proxy (bind it with `BIND_HOST` or don't publish
  it), or a client can rotate `X-Forwarded-For` and get unlimited buckets.
- **No background jobs.** Rotating backups and scheduled bank sync are both
  skipped — a demo instance has nothing worth backing up and no bank to sync.

A demo instance needs no persistent volume; give it ephemeral storage and no bank
credentials. Run it as a **separate instance** from your real one — `DEMO_MODE`
protects the API, but pointing it at your own data volume still serves that data
to the internet on `GET /api/data`.

```yaml
# Docker Compose snippet for a demo instance
environment:
  DEMO_MODE: "1"
  ALLOWED_HOSTS: "demo.example.com"
  TRUST_PROXY: "10.89.0.2"       # the reverse proxy's exact IP on the demo network
```

## Data persistence

Everything you enter lives in one SQLite database inside the named Docker volume **`headroom_data`** on your machine — there is no browser storage and nothing in the cloud. The volume is independent of the container, which is what makes your data stick around.

**Your data survives:**
- Stopping/starting the app (`just down` / `just up`, or `docker stop`/`start`)
- Rebooting your laptop
- Updating to a new version (see [Updating](#updating))

**Your data is only removed if you explicitly delete it:**
- `docker compose down -v` (the `-v` deletes the volume), or
- `docker volume rm headroom_data`

### Backups

The volume is the only live copy, so keep a backup — three options:

1. **Automatic rotating snapshots (on by default).** The container writes a timestamped SQLite snapshot into `/data/backups` on a schedule and prunes to the newest N, so you always have recent copies without remembering to run anything. Tune via `docker-compose.yml`: `BACKUP_INTERVAL_HOURS` (default `24`, set `0` to disable) and `BACKUP_KEEP` (default `7`). These live on the same volume, so pair them with an occasional off-volume copy (below).
2. **In-app export (best, portable).** **Settings → Export** downloads your entire state as a single JSON file. This is the safest backup: it's independent of Docker, survives losing the volume, and can be imported on a fresh install or a different machine via **Settings → Import**. Because it holds your full accumulated transaction history, an occasional export is a complete backup.
3. **Database snapshot (off-volume).** `just backup` copies the live SQLite file to the host `./backups/` (timestamped, gitignored).

> **No backup carries the bank connection — on purpose.** `just backup` copies `/data/database.sqlite` and nothing else, and the JSON export holds your finance data alone. The Enable Banking link lives beside the database as its own files in the volume (`eb-config.json`, `eb-session.json`, `eb-pending.json`, `eb-key.pem`, `eb-master.key`), and it is left out of both because those files hold OAuth tokens and a private key — credentials that have no business sitting in a file you copy around or hand to another machine. They stay in the volume, so this only shows up when you restore onto a fresh one (see [Restore](#restore)).

### Restore

Both paths open a **preview** first, where you pick which sections to restore (income & work, budget & spending, assets/debt/goals, settings) — the rest of your data is left untouched — and a safety copy of your current data is downloaded before anything is replaced.

- **From a JSON export:** open the app and use **Settings → Import** (drop the file or browse).
- **From a SQLite snapshot (in-app):** **Settings → Import → "restore from a SQLite backup (.sqlite)"**, then pick a `just backup` file. The server reads the finance blob out of the uploaded database and hands it to the same import preview — no terminal needed.
- **From a SQLite snapshot (manual):** `docker cp backups/<file>.sqlite headroom:/data/database.sqlite && just restart` (for the pre-built image, replace `just restart` with `docker restart headroom`).
- **From an automatic snapshot:** list them with `docker exec headroom ls /data/backups`, copy one out with `docker cp headroom:/data/backups/<file>.sqlite ./backups/`, then use either SQLite-restore path above.

> **Restoring onto a fresh volume? Link the bank again.** All your money data comes back, but the bank connection does not — its credential files were never in the backup (see [Backups](#backups)). Nothing announces this: the app looks complete and simply stops pulling new transactions. Go to **Settings → Bank sync**, re-enter the Enable Banking application ID, callback URL and key, and connect the bank again. Transactions already in the restored data are kept; the sync picks up from there.

> Bank sync only reaches ~90 days back per fetch, but stored transactions are never dropped — they accumulate as you keep syncing. So your history keeps growing on your machine, and an export captures all of it. Sync regularly (don't leave gaps longer than ~90 days) and export now and then, and you have a durable, ever-growing record.

### HTTP API

The app is a thin JSON API over the single-blob store (no per-field endpoints). It's **unauthenticated by default** (single-user, loopback-bound — see [Security](#security)) unless you enable the [optional password](#optional-password); either way, don't expose it to an untrusted network. The endpoints the UI drives:

| Method & path | Purpose |
|---------------|---------|
| `GET /healthz` | Liveness probe (touches the DB). |
| `GET /api/version` | Running `version` + build `sha`. |
| `GET /api/config` | Server-side switches the client needs before it decides how to boot (currently just `demoMode`). |
| `GET /api/data` | The whole finance blob; `X-Data-Rev` header carries the revision. |
| `POST /api/data` | Overwrite the blob (shape-validated, last-write-wins with an optimistic-concurrency `X-Data-Rev` check → `409` on a stale write). |
| `POST /api/restore` | Restore helper: upload a `just backup` SQLite file (raw body, `application/octet-stream`); the server opens it **read-only**, extracts the `headroom` JSON blob and returns `{ data }`. **It never writes** — the client applies it through the normal import preview/confirm. Rejects a non-SQLite / non-Headroom file with `400`. |
| `GET /api/history` | Recent revisions (metadata only), newest first — backs the Settings restore-points card. |
| `POST /api/history/:rev/restore` | Re-commit a past revision as the new current state (itself recorded in history, so a restore is reversible). |
| `GET /api/auth/status` | Whether the optional password is enabled, its source, and whether the current session is authenticated. |
| `POST /api/auth/login` | Verify a password and set the session cookie. |
| `POST /api/auth/logout` | Clear the session cookie. |
| `POST /api/auth/config` | Enable/disable the optional password (or change it). Refused once it's env-forced. |
| `GET /api/inflation?from=YYYY-MM&to=YYYY-MM` | SSB CPI series (cached; `stale` flag when served from cache). Add **`&force=1`** to bypass the once-per-hour upstream-fetch cooldown for a user-initiated refresh. |
| `GET /api/wage-stats` | Curated national median-wage series. |
| `GET /api/kvmpris?postnr=####&type=…` | Average m²-price + sale count for the kommune a postnummer belongs to, by dwelling type (SSB) — backs the Loan page's estimated property value. Same cache/cooldown/serve-stale shape as inflation. |
| `GET /api/policyrate` | Norges Bank key policy rate series — backs the Loan page's compare-rate card. Same cache/cooldown/serve-stale shape as inflation. |
| `GET /api/prices?isin=…` | Latest price per ISIN (at most 50) from Yahoo Finance, for the holdings card's estimate. Only the ISINs leave the server. The ticker is looked up once, a price is kept 1 hour, and the last price is served with `stale` when Yahoo fails. `checkedAt` is when Yahoo last answered. Unofficial endpoint: the card falls back to the imported prices. Returns no prices on a demo instance. |
| `GET/POST/DELETE /api/bank/*` | Enable Banking transaction sync (`status`, `aspsps`, `link`, `callback`, `sync`, `backfill`, `config`, `key`, `connection/:id`) — see [`docs/bank-sync.md`](docs/bank-sync.md). A row in another currency is converted to kroner with Norges Bank's rate for its day (only currency codes and dates are sent); with no rate it is held back until a later sync. `backfill` asks for older rows once and fills in only the account fields that stored rows miss. |

## Tech stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS v4 |
| Charts | Recharts |
| Backend | Node.js, Express |
| Database | SQLite (better-sqlite3) |
| Serving | Express (static files) |
| Containers | Docker, Docker Compose |

## Repository structure

> **Note:** A simplified view of the main folders. Generated/ignored directories (`node_modules/`, `dist/`, `data/`, `backups/`) are omitted.

```
headroom
├── server/              # Express API + SQLite persistence
│   ├── index.js         # API, static SPA serving, host allowlist
│   ├── bank.js          # Bank-sync integration
│   ├── ssb.js           # SSB inflation fetch
│   └── seed.js          # Demo-data seeding
├── src/
│   ├── context/         # FinanceContext — single source of app state
│   ├── lib/             # Pure calc/domain logic + Vitest tests (tax, loan, debt)
│   ├── pages/           # One component per route (Budget, Dashboard, Assets…)
│   ├── components/      # Shared UI (modals, charts) + ui/ primitives
│   ├── hooks/           # Small shared hooks
│   └── i18n/            # Translation tables
├── public/              # PWA manifest and icons
├── desktop/             # Electron wrapper that ships server/ as a Mac/Windows app
├── mcp/                 # MCP server for AI clients
├── docs/                # Guides (bank sync) and README images
├── scripts/             # Yearly update of the tax deduction tables
└── Dockerfile
```

## CI/CD workflows

| Workflow | Trigger | Purpose |
|----------|---------|---------|
| [**CI**](.github/workflows/build.yml) | Push to `main`, PRs, manual | Typecheck, lint, test, then build and push the Docker image to GHCR |
| [**Release**](.github/workflows/release.yml) | Push to `main` | release-please keeps a release PR open; merging it cuts the release and attaches the desktop installers |
| [**Desktop build**](.github/workflows/desktop-build.yml) | All PRs, manual | Builds the Mac and Windows installers so a break surfaces before release. Installers build only when a PR touches what they package; the `Desktop installers` check reports either way, so it can be a required check |
| [**Dependency Review**](.github/workflows/dependency-review.yml) | PRs | Blocks PRs that introduce known-vulnerable dependencies |
| [**Scorecard**](.github/workflows/scorecard.yml) | Push to `main`, weekly | OpenSSF supply-chain score published to the Security tab |
| [**Container Scan**](.github/workflows/container-scan.yml) | Push to `main`, weekly | Trivy scan of the image; findings to the Security tab |
| [**Dependabot**](.github/dependabot.yml) | Weekly | Grouped dependency-update PRs (npm root, `server/`+`desktop/` paired, GitHub Actions, Docker). Security fixes and non-major bumps [auto-merge](.github/workflows/dependabot-automerge.yml) once the required checks pass |

---

<div align="center">

### ⭐ Star this repo if you find it useful ⭐

<a href="https://www.star-history.com/#mortennordbye/headroom&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=mortennordbye/headroom&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=mortennordbye/headroom&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=mortennordbye/headroom&type=Date" width="600" />
  </picture>
</a>

Made by [Morten Nordbye](https://nordbye.it/)

</div>
