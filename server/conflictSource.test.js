import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';

// A 409 names who wrote since the client's rev (`currentSource`), so a client
// takes a restore, undo or import made elsewhere instead of merging into it.
const require = createRequire(import.meta.url);
let dataDir;
let server;
let base;
const savedDataDir = process.env.DATA_DIR;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-conflict-source-'));
  process.env.DATA_DIR = dataDir;
  delete require.cache[require.resolve('./index.js')];
  const app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

const post = (payday, rev, source = 'ui') => fetch(`${base}/api/data`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Data-Rev': String(rev), 'X-Headroom-Source': source },
  body: JSON.stringify({ ...fullFixture(), payday }),
});
const rev = async () => Number((await fetch(`${base}/api/data`, { method: 'HEAD' })).headers.get('X-Data-Rev'));
const history = (r, action) => fetch(`${base}/api/history/${r}/${action}`, { method: 'POST', headers: { 'X-Headroom-Source': 'ui' } });
/** A stale save on `stale`, after the writes in between: the 409's currentSource. */
const staleSource = async (stale) => {
  const res = await post(99, stale);
  expect(res.status).toBe(409);
  return (await res.json()).currentSource;
};

describe('409 currentSource', () => {
  it('names the source of the newest write for an edit (ui, mcp)', async () => {
    expect((await post(1, await rev())).status).toBe(200);
    const stale = await rev();
    expect((await post(2, stale, 'ui')).status).toBe(200);
    expect(await staleSource(stale)).toBe('ui');
    const stale2 = await rev();
    expect((await post(3, stale2, 'mcp')).status).toBe(200);
    expect(await staleSource(stale2)).toBe('mcp');
  });

  it('names an import since the client\'s rev, also under a later edit', async () => {
    const stale = await rev();
    expect((await post(4, stale, 'import')).status).toBe(200);
    expect((await post(5, await rev(), 'mcp')).status).toBe(200);
    expect(await staleSource(stale)).toBe('import');
  });

  it('names a restore and an undo', async () => {
    const first = await rev();
    expect((await post(6, first)).status).toBe(200);
    const stale = await rev();
    expect((await history(first, 'restore')).status).toBe(200);
    expect(await staleSource(stale)).toBe('restore');
    const before = await rev();
    expect((await post(7, before, 'mcp')).status).toBe(200);
    const stale2 = await rev();
    expect((await history(stale2, 'undo')).status).toBe(200);
    expect(await staleSource(stale2)).toBe('undo');
  });

  it('is null when the history cannot tell: a gap in the rows, or a client rev ahead of the server', async () => {
    const stale = await rev();
    expect((await post(8, stale, 'mcp')).status).toBe(200);
    const middle = await rev();
    expect((await post(9, middle, 'mcp')).status).toBe(200);
    expect((await post(10, await rev(), 'mcp')).status).toBe(200);
    expect(await staleSource(stale)).toBe('mcp');
    const Database = require('better-sqlite3');
    const db = new Database(path.join(dataDir, 'database.sqlite'));
    db.prepare('DELETE FROM finance_history WHERE rev = ?').run(middle + 1);
    db.close();
    expect(await staleSource(stale)).toBeNull();
    // A data volume put back from a backup: the tab's rev is ahead of the server's.
    expect(await staleSource((await rev()) + 5)).toBeNull();
  });
});
