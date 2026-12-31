import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const express = require('express');
const { mountStatic } = require('./staticAssets');

const BIG = '// a line of code\n'.repeat(500);

describe('mountStatic', () => {
  let dist;
  let server;
  let base;

  beforeAll(async () => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-static-'));
    fs.mkdirSync(path.join(dist, 'static'));
    fs.writeFileSync(path.join(dist, 'static', 'index-abc123.js'), 'export {};');
    fs.writeFileSync(path.join(dist, 'static', 'big-abc123.js'), BIG);
    fs.writeFileSync(path.join(dist, 'static', 'font-abc123.woff2'), BIG);
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html>');
    fs.writeFileSync(path.join(dist, 'sw.js'), '// sw');
    const app = express();
    app.get('/api/data', (_req, res) => res.json({ big: BIG }));
    mountStatic(app, dist);
    server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(() => {
    server.close();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it('caches hashed chunks for good', async () => {
    const res = await fetch(`${base}/static/index-abc123.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  it.each(['/', '/index.html', '/sw.js', '/budget'])('keeps %s revalidating', async (url) => {
    const res = await fetch(`${base}${url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=0');
  });

  it('404s a missing chunk instead of serving the shell', async () => {
    const res = await fetch(`${base}/static/gone-000000.js`);
    expect(res.status).toBe(404);
  });

  // Plain http: fetch would undo the compression before the test sees it.
  const raw = (url, headers = {}) => new Promise((resolve, reject) => {
    http.get(`${base}${url}`, { headers: { 'accept-encoding': 'gzip, br', ...headers } }, (res) => {
      let bytes = 0;
      res.on('data', (c) => { bytes += c.length; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes }));
    }).on('error', reject);
  });

  it('compresses text files, and only for a client that accepts it', async () => {
    const res = await raw('/static/big-abc123.js');
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers.vary).toContain('Accept-Encoding');
    expect(res.bytes).toBeLessThan(BIG.length / 10);
    const plain = await raw('/static/big-abc123.js', { 'accept-encoding': 'identity' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.bytes).toBe(BIG.length);
  });

  it('answers 304 to the ETag of a compressed file', async () => {
    const { headers } = await raw('/static/big-abc123.js');
    const again = await raw('/static/big-abc123.js', { 'if-none-match': headers.etag });
    expect(again.status).toBe(304);
    expect(again.bytes).toBe(0);
  });

  it.each(['/static/font-abc123.woff2', '/api/data'])('leaves %s as it is', async (url) => {
    const res = await raw(url);
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
  });
});
