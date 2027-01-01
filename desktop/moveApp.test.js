// The move can put another copy of the app in the Trash and it restarts the app,
// so the cases that matter are the ones where the offer must not appear.

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { APP_ID, APP_BUNDLE, translocatedFrom, moveOffer, bundleInfo, moveProblem } from './moveApp.js';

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
    expect(moveOffer({ ...onDiskImage, canWrite: false, installed: { id: APP_ID, version: '3.4.0' } })).toBeNull();
  });

  it('names the older copy it would replace', () => {
    expect(moveOffer({ ...onDiskImage, installed: { id: APP_ID, version: '3.4.0' } })).toEqual({ replaces: '3.4.0' });
  });

  it("never offers to replace another vendor's Headroom.app", () => {
    for (const id of ['com.example.headroom', null]) {
      expect(moveOffer({ ...onDiskImage, installed: { id, version: '3.4.0' } })).toBeNull();
    }
  });

  it('says nothing for a renamed copy', () => {
    expect(moveOffer({ ...onDiskImage, bundlePath: '/Volumes/Headroom/Headroom 2.app' })).toBeNull();
    expect(moveOffer({ ...translocated('/Users/me/Downloads/Headroom 2.app'), bundlePath: TRANSLOCATED.replace('Headroom', 'Headroom 2') })).toBeNull();
  });

  it('never offers to replace the same, a newer or an unreadable version', () => {
    for (const version of ['3.5.0', '3.10.0', null]) {
      expect(moveOffer({ ...onDiskImage, installed: { id: APP_ID, version } })).toBeNull();
    }
  });
});

describe('bundleInfo', () => {
  it('reads the id and version from an Info.plist', () => {
    const plist = '<dict>\n<key>CFBundleIdentifier</key>\n<string>it.nordbye.headroom</string>\n<key>CFBundleShortVersionString</key>\n\t<string>3.4.0</string>\n</dict>';
    expect(bundleInfo(plist)).toEqual({ id: 'it.nordbye.headroom', version: '3.4.0' });
  });

  it('is null for what is not there', () => {
    expect(bundleInfo('bplist00')).toEqual({ id: null, version: null });
  });

  it('matches the names the build uses', () => {
    const config = readFileSync(new URL('./electron-builder.yml', import.meta.url), 'utf8');
    expect(config).toContain(`\nproductName: ${APP_BUNDLE.replace('.app', '')}\n`);
    expect(config.startsWith(`appId: ${APP_ID}\n`)).toBe(true);
  });
});

describe('moveProblem', () => {
  const failed = (before, after) => moveProblem({ reason: 'error', before, after });

  it('says only how to do it by hand when nothing changed', () => {
    for (const text of [failed(null, null), failed(7, 7)]) {
      expect(text).toMatch(/^To move Headroom yourself/);
    }
  });

  it('says where the old version went when the copy did not start', () => {
    expect(failed(7, null)).toContain('old version is in the Trash');
    expect(failed(7, null)).not.toContain('incomplete');
  });

  it('says the new copy is incomplete, with or without an old version', () => {
    expect(failed(7, 8)).toContain('old version is in the Trash');
    expect(failed(7, 8)).toContain('incomplete');
    expect(failed(null, 8)).toContain('incomplete');
    expect(failed(null, 8)).not.toContain('Trash');
  });

  it('names the reason when the move never started', () => {
    expect(moveProblem({ reason: 'unsaved', before: 7, after: 7 })).toContain('not saved yet');
    expect(moveProblem({ reason: 'space', before: 7, after: 7 })).toContain('free space');
    expect(moveProblem({ reason: 'running', before: 7, after: 7 })).toContain('is running');
    expect(moveProblem({ reason: 'exists', before: 7, after: 7 })).toContain('already a copy');
  });
});
