import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// bank.js resolves DATA_DIR and EB_APP_ID when it loads, so set them first.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-finishlink-'));
process.env.DATA_DIR = dir;
process.env.EB_APP_ID = '00000000-0000-4000-8000-000000000000';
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

// The ledger keeps a disconnected bank's rows. A re-add gets new account uids,
// so the rows must keep their account key, or the sync's 90 days split the
// account in two and duplicate when the bank changed its reference format.
describe('re-adding a disconnected bank', () => {
  const sessionPath = path.join(dir, 'eb-session.json');

  it('keeps the account key of the same account', async () => {
    fs.writeFileSync(sessionPath, JSON.stringify({ connections: [{
      id: 'aaaa1111-x', aspsp: 'Bank', idPrefix: 'eb-aaaa1111-', session_id: 'old',
      accounts: [{ uid: 'u2', key_uid: 'u1', iban: 'NO1212345678903', name: 'Checking' }],
    }] }));
    bank.removeConnection('aaaa1111-x');
    expect(bank.getStatus().connections).toEqual([]);
    fs.writeFileSync(path.join(dir, 'eb-key.pem'), crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
    fs.writeFileSync(pendingPath, JSON.stringify({ state: 's-9', aspspName: 'Bank', connectionId: 'aaaa1111-x', idPrefix: 'eb-aaaa1111-' }));
    const session = { session_id: 'new', accounts: [{ uid: 'u3', account_id: { iban: 'NO1212345678903' } }] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(session) })));
    await bank.finishLink('code', 's-9');
    expect(bank.getStatus().connections[0].accounts.map((a) => a.key)).toEqual(['aaaa1111:u1']);
  });
});
