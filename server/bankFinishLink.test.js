import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// bank.js resolves DATA_DIR when it loads, so set it first.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-finishlink-'));
process.env.DATA_DIR = dir;
const bank = createRequire(import.meta.url)('./bank.js');
const pendingPath = path.join(dir, 'eb-pending.json');

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllGlobals());

// The callback's answer can reach the server from a headroom:// address any web
// page can open, so it must name the link that was started, before the code is
// ever sent to Enable Banking.
describe('finishLink state check', () => {
  const start = () => fs.writeFileSync(pendingPath, JSON.stringify({ state: 's-1', aspspName: 'Bank', connectionId: 'c1' }));

  it('refuses an answer without a state', async () => {
    start();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(bank.finishLink('code', '')).rejects.toThrow('state mismatch');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses another link\'s state', async () => {
    start();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(bank.finishLink('code', 's-2')).rejects.toThrow('state mismatch');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('names only the started link as pending', () => {
    start();
    expect(bank.isPendingState('s-1')).toBe(true);
    expect(bank.isPendingState('s-2')).toBe(false);
    expect(bank.isPendingState('')).toBe(false);
    fs.rmSync(pendingPath);
    expect(bank.isPendingState('s-1')).toBe(false);
  });
});
