import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';

// The real app on a throwaway DATA_DIR. A save that never got its answer (timed
// out, or still in flight when the tab was hidden) may have committed; the next
// save names it in X-After-Save and must not be rejected as stale because of it,
// while a write by anyone else still is.
const require = createRequire(import.meta.url);
let dataDir;
let server;
let base;
const savedDataDir = process.env.DATA_DIR;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-aftersave-'));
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

const post = (blob, headers) => fetch(`${base}/api/data`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(blob),
});
const current = async () => {
  const res = await fetch(`${base}/api/data`);
  return { blob: await res.json(), rev: Number(res.headers.get('X-Data-Rev')) };
};
const blob = (payday) => ({ ...fullFixture(), payday });

describe('POST /api/data with X-After-Save', () => {
  it('accepts a save on top of its own unanswered save', async () => {
    const { rev } = await current();
    expect((await post(blob(10), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-aaaa-1' })).status).toBe(200);
    // The tab never heard back, so it still holds `rev`.
    const res = await post(blob(11), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-aaaa-2', 'X-After-Save': 'save-aaaa-1' });
    expect(res.status).toBe(200);
    expect((await current()).blob.payday).toBe(11);
  });

  it('accepts a chain of them, each naming the one before', async () => {
    const { rev } = await current();
    expect((await post(blob(12), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-bbbb-1' })).status).toBe(200);
    expect((await post(blob(13), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-bbbb-2', 'X-After-Save': 'save-bbbb-1' })).status).toBe(200);
    expect((await post(blob(14), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-bbbb-3', 'X-After-Save': 'save-bbbb-2' })).status).toBe(200);
    expect((await current()).blob.payday).toBe(14);
  });

  it('accepts a save naming several unanswered saves when one of them is the newest write', async () => {
    const { rev } = await current();
    expect((await post(blob(21), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-eeee-1' })).status).toBe(200);
    // save-eeee-2 never reached the server; the next save names both.
    const res = await post(blob(22), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-eeee-3', 'X-After-Save': 'save-eeee-1,save-eeee-2' });
    expect(res.status).toBe(200);
    expect((await current()).blob.payday).toBe(22);
  });

  it('still rejects it when another writer saved after that save', async () => {
    const { rev } = await current();
    expect((await post(blob(15), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-cccc-1' })).status).toBe(200);
    expect((await post(blob(20), { 'X-Data-Rev': String(rev + 1) })).status).toBe(200);
    const res = await post(blob(16), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-cccc-2', 'X-After-Save': 'save-cccc-1' });
    expect(res.status).toBe(409);
    expect((await current()).blob.payday).toBe(20);
  });

  it('still rejects a save that names a different save or a different base rev', async () => {
    const { rev } = await current();
    expect((await post(blob(17), { 'X-Data-Rev': String(rev), 'X-Save-Id': 'save-dddd-1' })).status).toBe(200);
    expect((await post(blob(18), { 'X-Data-Rev': String(rev), 'X-After-Save': 'save-other-1' })).status).toBe(409);
    expect((await post(blob(18), { 'X-Data-Rev': String(rev - 1), 'X-After-Save': 'save-dddd-1' })).status).toBe(409);
    expect((await current()).blob.payday).toBe(17);
  });
});
