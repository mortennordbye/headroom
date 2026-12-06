'use strict';

// The update check: ask GitHub what the latest release is and say whether it is
// newer than what is running. Everything that touches Electron — the dialog,
// remembering a skipped version — stays in main.js, so this stays testable.
//
// It only ever *tells* the user. Installing the update is a download and a
// double-click, the same as the first install. A silent self-installing updater
// would need a signed build to work on macOS (Squirrel.Mac refuses the ad-hoc
// signature this app ships with), so it would be Windows-only — see BACKLOG.

const REPO = 'mortennordbye/headroom';
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const LATEST_PAGE = `https://github.com/${REPO}/releases/latest`;

// The cask in mortennordbye/homebrew-tap (.github/workflows/homebrew-tap.yml).
const CASK = 'headroom-finance';
// Each command refreshes the tap first: brew's own auto-update can be a day old,
// and an old tap would not know the release this notice is about.
const BREW_UPGRADE = `brew update && brew upgrade --cask ${CASK}`;
// The cask has `arch arm: "arm64", intel: "x64"`, so a reinstall with the Apple
// Silicon brew fetches the arm64 build. Used when an Intel build runs under Rosetta.
const BREW_REINSTALL = `brew update && brew reinstall --cask ${CASK}`;
// Apple Silicon and Intel Homebrew prefixes, Apple Silicon first. Homebrew keeps
// a Caskroom entry for every installed cask, so its presence means brew owns the
// install and a downloaded DMG would only put the app out of step with what brew
// records.
const BREW_PREFIXES = ['/opt/homebrew', '/usr/local'];
const ARM_BREW_PREFIX = '/opt/homebrew';

// Returns the prefix of the Homebrew that installed the app, or null when brew
// did not. `exists` is injected (fs.existsSync in main.js) so this stays testable.
function homebrewPrefix({ platform, exists }) {
  if (platform !== 'darwin') return null;
  return BREW_PREFIXES.find((prefix) => exists(`${prefix}/Caskroom/${CASK}`)) ?? null;
}

// release-please only ever cuts plain x.y.z tags, so there is no prerelease
// ordering to get right. Anything else is unparseable and treated as "no news".
function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value ?? '').trim());
  return match ? match.slice(1, 4).map(Number) : null;
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

// Resolves to the newer version string, or null — up to date, deliberately
// skipped, offline, rate-limited, GitHub having a bad day. A check the user
// never asked for has no business reporting its own failures at them, so every
// error path is just null.
async function findUpdate({ currentVersion, skippedVersion = null, fetchImpl = fetch, timeoutMs = 10000 }) {
  let tag;
  try {
    const res = await fetchImpl(LATEST_API, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    tag = (await res.json()).tag_name;
  } catch {
    return null;
  }
  if (!isNewer(tag, currentVersion)) return null;
  // Report the normalised version, not the raw tag: the skip file stores this
  // form, and it is what goes in front of the user.
  const version = parseVersion(tag).join('.');
  return version === skippedVersion ? null : version;
}

module.exports = {
  parseVersion,
  isNewer,
  findUpdate,
  homebrewPrefix,
  LATEST_PAGE,
  BREW_UPGRADE,
  BREW_REINSTALL,
  ARM_BREW_PREFIX,
};
