import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { effectiveIntervalHours, createBankSyncController } from './bankSync.js';

// bank.js resolves DATA_DIR when it loads, so point it at a throwaway dir first.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-autosync-'));
process.env.DATA_DIR = dir;
const bank = createRequire(import.meta.url)('./bank.js');
const configPath = path.join(dir, 'eb-config.json');

describe('autoSyncDaily setting', () => {
  it('is unset (null) until saved, and reads as off in the status', () => {
    expect(bank.getAutoSyncDaily()).toBeNull();
    expect(bank.getStatus().autoSyncDaily).toBe(false);
  });

  it('saves to eb-config.json next to the other settings, and reads back', () => {
    fs.writeFileSync(configPath, JSON.stringify({ redirectUrl: 'https://example.test/api/bank/callback' }));
    bank.setAutoSyncDaily(true);
    expect(bank.getAutoSyncDaily()).toBe(true);
    expect(bank.getStatus().autoSyncDaily).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(cfg).toEqual({ redirectUrl: 'https://example.test/api/bank/callback', autoSyncDaily: true });
    bank.setAutoSyncDaily(false);
    expect(bank.getAutoSyncDaily()).toBe(false);
    expect(bank.getStatus().autoSyncDaily).toBe(false);
  });

  it('rejects anything that is not a boolean, and keeps the saved value', () => {
    bank.setAutoSyncDaily(true);
    for (const bad of ['true', 1, 0, null, {}, []]) {
      expect(() => bank.setAutoSyncDaily(bad)).toThrow(/true or false/);
    }
    expect(bank.getAutoSyncDaily()).toBe(true);
  });
});

describe('effectiveIntervalHours', () => {
  it('the setting decides once set: on is 24 h, off is off, whatever the env says', () => {
    expect(effectiveIntervalHours(true, 0)).toBe(24);
    expect(effectiveIntervalHours(true, 6)).toBe(24);
    expect(effectiveIntervalHours(false, 6)).toBe(0);
  });

  it('falls back to BANK_SYNC_INTERVAL_HOURS when never set', () => {
    expect(effectiveIntervalHours(null, 6)).toBe(6);
    expect(effectiveIntervalHours(null, 0)).toBe(0);
  });
});

describe('createBankSyncController', () => {
  // A fake start that records each call and hands back a stoppable handle.
  function fakeStart() {
    const calls = [];
    const start = ({ intervalHours }) => {
      if (!(intervalHours > 0)) return null;
      const entry = { intervalHours, stopped: false };
      calls.push(entry);
      return { intervalHours, stop: () => { entry.stopped = true; } };
    };
    return { calls, start };
  }
  const opts = { runSync: async () => ({}), lastSyncAgeMs: () => Infinity };

  it('restarts the schedule at 24 h when the setting is turned on, and stops it when turned off', () => {
    let setting = null;
    const { calls, start } = fakeStart();
    const ctl = createBankSyncController({ envIntervalHours: 0, getAutoSyncDaily: () => setting, start, ...opts });
    expect(ctl.apply()).toBeNull(); // never set, env 0: off, nothing started
    expect(calls).toHaveLength(0);

    setting = true;
    expect(ctl.apply().intervalHours).toBe(24);
    expect(calls).toHaveLength(1);

    // No change: the running schedule is kept, not restarted.
    ctl.apply();
    expect(calls).toHaveLength(1);
    expect(calls[0].stopped).toBe(false);

    setting = false;
    expect(ctl.apply()).toBeNull();
    expect(calls[0].stopped).toBe(true);
  });

  it('uses the env interval until the setting is saved, then the setting replaces it', () => {
    let setting = null;
    const { calls, start } = fakeStart();
    const ctl = createBankSyncController({ envIntervalHours: 6, getAutoSyncDaily: () => setting, start, ...opts });
    expect(ctl.apply().intervalHours).toBe(6);
    setting = true;
    expect(ctl.apply().intervalHours).toBe(24);
    expect(calls[0].stopped).toBe(true);
    expect(calls[1].intervalHours).toBe(24);
    ctl.stop();
    expect(calls[1].stopped).toBe(true);
  });

  it('passes runSync and lastSyncAgeMs through to the schedule', () => {
    let seen;
    const ctl = createBankSyncController({
      envIntervalHours: 0, getAutoSyncDaily: () => true, ...opts,
      start: (o) => { seen = o; return { intervalHours: o.intervalHours, stop() {} }; },
    });
    ctl.apply();
    expect(seen).toMatchObject({ intervalHours: 24, runSync: opts.runSync, lastSyncAgeMs: opts.lastSyncAgeMs });
  });
});
