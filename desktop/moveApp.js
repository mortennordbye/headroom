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
 * - `installed`: null, or `{ version }` of the copy in /Applications (version null
 *   when it could not be read).
 */
function moveOffer({
  bundlePath, readOnly, translocatedSource, homebrew, canWrite, inHomeApplications, installed, currentVersion,
}) {
  if (homebrew || !canWrite || inHomeApplications) return null;
  const translocated = bundlePath.includes('/AppTranslocation/');
  if (translocated) {
    // An app in Applications can be translocated too. Unknown counts as that.
    if (!translocatedSource || translocatedSource.split('/').includes('Applications')) return null;
  } else if (!bundlePath.startsWith('/Volumes/') || !readOnly) {
    return null;
  }
  if (!installed) return { replaces: null };
  // Never offer to go back to an older version, or to replace like with like.
  return isNewer(currentVersion, installed.version) ? { replaces: installed.version } : null;
}

// CFBundleShortVersionString from an Info.plist, or null. electron-builder writes
// the XML form.
function bundleVersion(plist) {
  return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null;
}

module.exports = { translocatedFrom, moveOffer, bundleVersion };
