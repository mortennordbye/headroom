# Desktop app

Wraps the existing app as a downloadable Mac/Windows program for people who do not run Docker.
It is not a second implementation: `main.js` starts `server/index.js` in a child process and points
an Electron window at it. The API, the SQLite storage, the backups and the SSB fetches are all the
same code the container runs.

What differs from the container:

- `DATA_DIR` is the OS app-data dir (`~/Library/Application Support/Headroom/data`,
  `%APPDATA%\Headroom\data`) instead of a volume.
- `HOST=127.0.0.1`, so the listener is loopback-only (the container relies on the compose port
  mapping for that).
- There is no service worker. It buys nothing when the assets are already local and would only
  reintroduce the stale-shell problem after an app update. The SPA skips registering it when the user
  agent says Electron, and `main.js` clears any registration left by an older version.
- It checks for a new release on launch (`update.js`), which the browser and container versions have
  no need for.
- The bank link comes back over `headroom://` through an https relay page (see below).

## Bank linking

Enable Banking sends the browser back only to an `https://` address, and it refuses custom schemes
such as `headroom://`. The desktop app serves plain http on a loopback port that moves when 3737 is
taken, so its own address cannot be the redirect. The return goes in two hops instead:

1. The redirect URL is the relay page `https://mortennordbye.github.io/headroom/bank-return.html`.
   Settings fills it in on the desktop app (the field stays editable), and the user registers it on
   their Enable Banking application. The page is static: the files in `relay/` are published
   unchanged to GitHub Pages by `.github/workflows/relay-pages.yml` when they change on `main`.
   No Headroom server takes part. A strict Content-Security-Policy in the page allows only its own
   script and stylesheet.
2. The page keeps only `code`, `state` and `error` and opens
   `headroom://bank-callback?code=…&state=…`. The OS hands that to the app: `open-url` on macOS,
   the command line of a second instance (or of the first launch) on Windows and Linux. `main.js`
   checks it with `deepLink.js` and loads `/api/bank/callback` on the port the server runs on now.
   The server finishes the link and shows Settings.

The scheme is in the macOS `Info.plist` (`protocols` in `electron-builder.yml`), and `main.js`
registers it at launch with `app.setAsDefaultProtocolClient`, which on Windows writes the per-user
registry key. If the browser does not open the app (the app is not installed, or the user declines
the browser's prompt), the relay page shows the fallback: paste the address into **Settings → Bank
sync → Finish linking**, the same way an http Docker install finishes.

The code is in the relay page's address, so GitHub Pages sees it in the request. It is single-use and short-lived, and
useless without the application's private key, which never leaves the local server. The server
also refuses an answer whose `state` does not match the link it started, error answers included, so
a web page that opens a `headroom://` address cannot finish a link. The app also ignores a
`headroom://` address while no bank link is in progress, so such a page cannot reload the window.

A desktop install that saved the old `https://127.0.0.1:3737/api/bank/callback` keeps it until the
user changes it. That still works through the paste fallback.

What is not tested: a full link against a real bank. The pure parts are unit-tested
(`deepLink.test.js`, `relay/bank-return.test.js`, `server/bankFinishLink.test.js`), but the OS
handover from browser to app and Enable Banking's acceptance of the relay URL need a real install
and a real BankID login.

## The update check

`update.js` asks the GitHub releases API for the latest tag once per launch and, if it is newer than
`app.getVersion()`, `main.js` offers **Download / Later / Skip this version**. Download opens the
releases page in the browser. A Homebrew install (a `headroom-finance` entry in
`/opt/homebrew/Caskroom` or `/usr/local/Caskroom`) gets **Copy command / Later / Skip this version**
instead: the notice tells the user to run `brew update && brew upgrade --cask headroom-finance`, and
Copy command puts that on the clipboard. `brew update` comes first because brew refreshes the tap on
its own only about once a day. The notice for the Intel build running under Rosetta does the same
with `brew update && brew reinstall --cask headroom-finance` when the cask is in `/opt/homebrew`
(the Apple Silicon brew, which picks the arm64 build). An Intel brew in `/usr/local` would install
the Intel build again, so that case keeps the download page. Skip writes the version to
`update-state.json` in the app-data dir (next to `data/`, not inside it — that folder is the user's
financial data and what the backups promise to hold). Every failure path is silent: offline,
rate-limited, unparseable tag. A check nobody asked for should not interrupt anyone with its own
problems.

It does not install anything. A self-installing updater needs a real signature to work on macOS —
Squirrel.Mac refuses the ad-hoc signature these builds carry — so it would be Windows-only, which is
not worth `electron-updater` plus `latest.yml` publishing. See `BACKLOG.md`.

The check is skipped when `app.isPackaged` is false, so `npm start` never nags: in development
`getVersion()` is `desktop/package.json`'s, which trails the released tag between releases.

## The offer to move to Applications

On macOS, a copy that runs from a mounted disk image, or from the temporary place where Gatekeeper
runs a downloaded app (translocation), starts slower than an installed one. `main.js` then offers
**Move / Later / Don't show again** after the window is up and moves the app with Electron's
`app.moveToApplicationsFolder()`. `moveApp.js` decides when to ask. Only one dialog appears per
launch, in this order: the Intel version on an Apple chip, this offer, the update check.

On a yes, the page saves first. Nothing is moved while the newest edit cannot be saved or when
`/Applications` has too little free space. Then Electron copies the app, quits this one (so the unsaved-changes check and the server stop
run as on any quit) and opens the new copy when the old process is gone. It also removes the
quarantine mark from the new copy, which the user has already allowed to run.

An older version in `/Applications` is named in the question, the button says **Replace**, and the
old version goes to the Trash. A running copy is never replaced. If the move fails, a message says
how to do it by hand, and also when the old version is in the Trash or the new copy is incomplete. The
app stays open.

There is no offer when:

- The app is in an Applications folder, was installed with Homebrew, or has a copy in `~/Applications`.
- `/Applications` has the same or a newer version, or another vendor's `Headroom.app`.
- The app was renamed (`Headroom 2.app`), or a bank return started it.
- The move needs an admin password. Electron then deletes an existing copy without asking, so a
  standard (non-admin) account has to move the app by hand.
- The app runs from a writable place such as an external drive, where Electron would delete the
  original.

The decision is unit-tested (`moveApp.test.js`). The move from a disk image was tried once on a
GitHub macOS runner, with and without an older copy in `/Applications`; CI does not repeat it. A
translocated download is not tested.

## Building locally

```bash
npm run build        # in the repo root, produces dist/
cd desktop
npm install          # postinstall rebuilds better-sqlite3 against Electron's ABI
npm start            # run it
npm run dist         # produce an installer in desktop/release/
```

`npm run sync` (which `start` and `dist` both run) copies the server sources and the frontend build
into `desktop/server/`, so development and the released app execute an identical tree. That
directory is generated and gitignored.

## Releasing

Nothing to do by hand. release-please watches the conventional-commit messages on `main` and keeps
a `chore(main): release x.y.z` PR up to date. Merging that PR cuts the GitHub release, and
`.github/workflows/release.yml` then builds macOS arm64, macOS x64 and Windows x64 and attaches
the installers to it, in the same run. The version comes from release-please, which also writes it
into `package.json`, `server/package.json` and this package.

The release then points the cask in
[`mortennordbye/homebrew-tap`](https://github.com/mortennordbye/homebrew-tap) at the new DMGs
(`.github/workflows/homebrew-tap.yml`). The release App must be installed on that repository. If the
update fails, the release itself is unaffected and the workflow can be re-run by hand.

If one platform's build is lost (a runner that never starts, a network timeout), the release gets
the installers that did build, with a `SHA256SUMS.txt` that lists only those. The run ends red and
the cask stays on the previous version. To complete the release, use "Re-run failed jobs" on that
run: it builds the missing platform, uploads the full set with new checksums and then updates the
cask. Do it within 7 days, while the run still has the installers from the first attempt. If every
build is lost, nothing is attached and the same re-run fixes it.

The build (without the release) also runs on any PR touching `desktop/` or `server/`, so a break
shows up there rather than at release time.

## Two things to keep in mind

**The dependency list is duplicated.** `desktop/package.json` repeats the four runtime deps from
`server/package.json` because Electron's Node needs its own (ABI-matched) copy. `deps.test.js`
fails the build if the two drift, so adding a server dependency without adding it here is caught by
`npm test`. Dependabot updates both.

**The builds are unsigned.** macOS is ad-hoc signed (`identity: '-'` in `electron-builder.yml`),
which is what keeps Apple Silicon from rejecting the download outright, but users still get an
"unidentified developer" prompt on macOS and a SmartScreen prompt on Windows.

macOS needs a paid Apple Developer account, see `BACKLOG.md`. **Windows does not:**
[SignPath Foundation](https://signpath.org/) issues free OV code signing certificates to open source
projects, and `desktop-build.yml` is already wired for it. The steps are skipped while
`SIGNPATH_API_TOKEN` is unset, so today's releases ship unsigned exactly as before. Turning it on is
configuration, not a code change:

1. Apply at [signpath.org](https://signpath.org/). Headroom meets the stated conditions — OSI
   license with no dual-licensing, no proprietary components, actively maintained, already released,
   built from source in CI by a repository the team owns, and every signing request approved by a
   human. Expect days to weeks.
2. Set the repository secret `SIGNPATH_API_TOKEN`, and four repository variables:
   `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG`,
   `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`. Use SignPath's Electron/NSIS artifact configuration so
   the binaries nested inside the installer get signed too, not just the outer `.exe`.
3. The next release build uploads the unsigned `.exe`, waits (up to an hour) for the signing request
   to be approved in SignPath, and attaches the signed installer instead.

Worth knowing before applying: the certificate is issued to SignPath Foundation, so **that** is the
publisher Windows names — not Morten Nordbye. The trade is a known, reputable publisher instead of
an unknown one. Their terms also require the project to publish a code signing policy saying so, so
on approval add to the root `README.md` (not before — until it is signed the sentence is untrue):

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by
> [SignPath Foundation](https://signpath.org/).
