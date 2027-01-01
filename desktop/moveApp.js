'use strict';

// When to offer to move the app to /Applications. A copy that runs from a disk
// image, or from the temporary read-only mount Gatekeeper makes for a downloaded
// app (translocation), starts slower, and nothing tells the user why. Everything
// that touches Electron, the disk or the dialog stays in main.js.
//
// Electron does the move. Its conflictHandler is not enough to protect a copy that
// is already there: when /Applications or that copy is not writable, Electron asks
// for an admin password and deletes the copy without calling the handler. So the
// cases that would take that path get no offer at all.

const { isNewer } = require('./update');

// appId and productName in electron-builder.yml.
const APP_ID = 'it.nordbye.headroom';
const APP_BUNDLE = 'Headroom.app';

// The path the app was really opened from, for a translocated app. macOS mounts
// that path, so it is the source in the output of `mount`:
//   /Users/me/Downloads/Headroom.app on /private/var/…/AppTranslocation/<id> (nullfs, …)
// Null when the app is not translocated or the mount is not listed.
function translocatedFrom(bundlePath, mountOutput) {
  const id = /\/AppTranslocation\/[^/]+/.exec(bundlePath)?.[0];
  if (!id) return null;
  const line = mountOutput.split('\n').find((l) => l.includes(`${id} (`));
  return line ? line.slice(0, line.lastIndexOf(' on ')) : null;
}

/**
 * Returns null for no offer, or `{ replaces }`: the version of the older copy in
 * /Applications that the move would put in the Trash, or null when there is none.
 *
 * - `readOnly`: the volume the app runs from is read-only, as a disk image is. An
 *   external drive is not, and Electron would delete the app from it after the copy.
 * - `translocatedSource`: from translocatedFrom().
 * - `canWrite`: no admin password is needed for /Applications and the copy in it.
 * - `inHomeApplications`: there is a copy in ~/Applications.
 * - `installed`: null, or the bundleInfo() of /Applications/Headroom.app.
 */
function moveOffer({
  bundlePath, readOnly, translocatedSource, homebrew, canWrite, inHomeApplications, installed, currentVersion,
}) {
  // Electron keeps the file name, so a renamed copy ("Headroom 2.app") would land
  // next to an installed one instead of replacing it.
  if (!bundlePath.endsWith(`/${APP_BUNDLE}`)) return null;
  if (homebrew || !canWrite || inHomeApplications) return null;
  const translocated = bundlePath.includes('/AppTranslocation/');
  if (translocated) {
    // An app in Applications can be translocated too. Unknown counts as that.
    if (!translocatedSource || translocatedSource.split('/').includes('Applications')) return null;
  } else if (!bundlePath.startsWith('/Volumes/') || !readOnly) {
    return null;
  }
  if (!installed) return { replaces: null };
  // Another vendor's app can have the same name.
  if (installed.id !== APP_ID) return null;
  // Never offer to go back to an older version, or to replace like with like.
  return isNewer(currentVersion, installed.version) ? { replaces: installed.version } : null;
}

// The id and version from an Info.plist, each null when absent. electron-builder
// writes the XML form.
function bundleInfo(plist) {
  const read = (key) => new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1] ?? null;
  return { id: read('CFBundleIdentifier'), version: read('CFBundleShortVersionString') };
}

/**
 * What to tell the user when the app was not moved. `before` and `after` are the
 * inode of /Applications/Headroom.app around the attempt, null when there is none.
 * Electron trashes the old copy, then copies, and leaves what it has when the copy
 * fails. So a changed inode means the old copy is in the Trash, and a new one is
 * an incomplete app.
 */
function moveProblem({ reason, before, after }) {
  if (reason === 'unsaved') return 'Your latest changes are not saved yet. Try again when they are.';
  if (reason === 'space') return 'There is not enough free space on this Mac.';
  if (reason === 'running') return 'The copy in your Applications folder is running. Quit it, then try again.';
  if (reason === 'exists') return 'There is already a copy in your Applications folder.';
  const parts = [];
  if (before !== null && after !== before) parts.push('The old version is in the Trash.');
  if (after !== null && after !== before) parts.push('The new copy in your Applications folder is incomplete. Delete it or replace it.');
  parts.push('To move Headroom yourself, quit it and drag it to your Applications folder in Finder.');
  return parts.join(' ');
}

module.exports = { APP_ID, APP_BUNDLE, translocatedFrom, moveOffer, bundleInfo, moveProblem };
