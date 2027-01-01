// The move can put another copy of the app in the Trash and it restarts the app,
// so the cases that matter are the ones where the offer must not appear.

import { describe, it, expect } from 'vitest';
import { translocatedFrom, moveOffer, bundleVersion } from './moveApp.js';

const TRANSLOCATED = '/private/var/folders/ab/xyz/T/AppTranslocation/1F2E-33/d/Headroom.app';
const mounts = (source) => [
  '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
  '/Users/me/Other.app on /private/var/folders/ab/xyz/T/AppTranslocation/9999-00 (nullfs, local, read-only)',
  `${source} on /private/var/folders/ab/xyz/T/AppTranslocation/1F2E-33 (nullfs, local, nodev, nosuid, read-only)`,
  '',
].join('\n');

const onDiskImage = {
  bundlePath: '/Volumes/Headroom 3.5.0-arm64/Headroom.app',
  readOnly: true,
  translocatedSource: null,
  homebrew: false,
  canWrite: true,
  inHomeApplications: false,
  installed: null,
  currentVersion: '3.5.0',
};
const translocated = (translocatedSource) => ({ ...onDiskImage, bundlePath: TRANSLOCATED, translocatedSource });

describe('translocatedFrom', () => {
  it('finds the path the app was opened from', () => {
    expect(translocatedFrom(TRANSLOCATED, mounts('/Users/me/Downloads/Headroom.app'))).toBe('/Users/me/Downloads/Headroom.app');
  });

  it('keeps a path that has " on " in it', () => {
    expect(translocatedFrom(TRANSLOCATED, mounts('/Volumes/Work on Mac/Headroom.app'))).toBe('/Volumes/Work on Mac/Headroom.app');
  });

  it('is null when the app is not translocated or the mount is not listed', () => {
    expect(translocatedFrom(onDiskImage.bundlePath, mounts('/x'))).toBeNull();
    expect(translocatedFrom(TRANSLOCATED, '')).toBeNull();
  });
});

describe('moveOffer', () => {
  it('offers the move from a disk image', () => {
    expect(moveOffer(onDiskImage)).toEqual({ replaces: null });
  });

  it('offers the move for a translocated download or disk image', () => {
    expect(moveOffer(translocated('/Users/me/Downloads/Headroom.app'))).toEqual({ replaces: null });
    expect(moveOffer(translocated('/Volumes/Headroom 3.5.0-arm64/Headroom.app'))).toEqual({ replaces: null });
  });

  it('says nothing for an app in Applications that macOS translocated, or when the source is unknown', () => {
    expect(moveOffer(translocated('/Applications/Headroom.app'))).toBeNull();
    expect(moveOffer(translocated('/Users/me/Applications/Headroom.app'))).toBeNull();
    expect(moveOffer(translocated(null))).toBeNull();
  });

  it('says nothing for an external drive or an ordinary folder', () => {
    expect(moveOffer({ ...onDiskImage, readOnly: false })).toBeNull();
    expect(moveOffer({ ...onDiskImage, bundlePath: '/Users/me/Desktop/Headroom.app' })).toBeNull();
  });

  it('says nothing for a Homebrew install or a copy in ~/Applications', () => {
    expect(moveOffer({ ...onDiskImage, homebrew: true })).toBeNull();
    expect(moveOffer({ ...onDiskImage, inHomeApplications: true })).toBeNull();
  });

  it('says nothing when the move needs an admin password', () => {
    expect(moveOffer({ ...onDiskImage, canWrite: false })).toBeNull();
    expect(moveOffer({ ...onDiskImage, canWrite: false, installed: { version: '3.4.0' } })).toBeNull();
  });

  it('names the older copy it would replace', () => {
    expect(moveOffer({ ...onDiskImage, installed: { version: '3.4.0' } })).toEqual({ replaces: '3.4.0' });
  });

  it('never offers to replace the same, a newer or an unreadable version', () => {
    for (const version of ['3.5.0', '3.10.0', null]) {
      expect(moveOffer({ ...onDiskImage, installed: { version } })).toBeNull();
    }
  });
});

describe('bundleVersion', () => {
  it('reads the version from an Info.plist', () => {
    const plist = '<dict>\n<key>CFBundleName</key>\n<string>Headroom</string>\n<key>CFBundleShortVersionString</key>\n\t<string>3.4.0</string>\n</dict>';
    expect(bundleVersion(plist)).toBe('3.4.0');
  });

  it('is null when there is none', () => {
    expect(bundleVersion('bplist00')).toBeNull();
  });
});
