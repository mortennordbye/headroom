// import_data action holdings and get_assets view holdings through the real server and the real MCP
// protocol, against a throwaway DATA_DIR (never live data). Made-up Nordnet
// exports in the parser's test layout; no real figures.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';
import { freePort } from './freePort';
import { addMonthsKey, osloMonthKey } from '../src/lib/date';

let BASE: string;
let proc: ChildProcess;
let mcp: Client;

const FUND_CSV = [
  'Navn\tValuta\tAntall\tKostpris\t1 dag %\tNAV\tBelåningsverdi\tKjøpsverdi NOK\tVerdi NOK\tAvkast. %\tAvkast. NOK',
  'Globalt indeksfond\tNOK\t612,4\t209,73\t0,1\t277,01\t0\t128 440,00\t169 640,00\t32,08\t41 200,00',
  'Teknologifond\tNOK\t81,9\t644,57\t−0,4\t857,14\t0\t52 790,00\t70 200,00\t32,98\t17 410,00',
].join('\r\n');
const FUNDS = { fileName: 'fondslister_konto-11112222_2026-08-15.csv', text: FUND_CSV };
const TX = {
  fileName: 'transactions_konto-11112222.csv',
  text: [
    'Id\tBokføringsdag\tPortefølje\tTransaksjonstype\tBeløp\tValuta',
    '1\t2020-01-10\t11112222\tINNSKUDD\t200 000,00\tNOK',
    '2\t2021-03-02\t11112222\tUTTAK INTERNET\t-20 000,00\tNOK',
  ].join('\r\n'),
};

async function waitForHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('throwaway server did not become healthy');
}

async function getBlob(): Promise<{ blob: ExportPayload; rev: number }> {
  const res = await fetch(`${BASE}/api/data`);
  return { blob: (await res.json()) as ExportPayload, rev: Number(res.headers.get('x-data-rev') ?? 0) };
}

async function store(blob: ExportPayload) {
  const { rev } = await getBlob();
  const res = await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': String(rev) },
    body: JSON.stringify(blob),
  });
  if (!res.ok) throw new Error(`store failed (${res.status})`);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { isError: !!r.isError, text: r.content[0].text, json: <T = Record<string, unknown>>() => JSON.parse(r.content[0].text) as T };
}

beforeAll(async () => {
  const port = await freePort();
  BASE = `http://localhost:${port}`;
  process.env.HEADROOM_URL = BASE;
  const dir = mkdtempSync(join(tmpdir(), 'hr-holdings-'));
  proc = spawn('node', ['server/index.js'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), BANK_SYNC_INTERVAL_HOURS: '0' },
    stdio: 'ignore',
  });
  await waitForHealth();
  await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': '0' },
    body: JSON.stringify(fullFixture()),
  });
  const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().server.connect(serverSide);
  mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(clientSide);
}, 30000);

afterAll(async () => {
  await mcp?.close();
  proc?.kill();
});

beforeEach(() => store(fullFixture()));

describe('import_data action holdings through the real server', () => {
  it('dryRun returns the review and saves nothing', async () => {
    const before = await getBlob();
    const r = await call('import_data', { action: 'holdings', holdings: { files: [FUNDS], dryRun: true } });
    expect(r.isError).toBe(false);
    expect(r.json()).toMatchObject({
      dryRun: true,
      refused: null,
      accounts: [{ id: '11112222', target: 'portfolio', positions: 2, value: 239840, empty: false }],
      changes: [
        { figure: 'assets.portfolio', from: 500000, to: 239840 },
        { figure: 'assets.unrealizedGain', from: 100000, to: 239840 - 181230 },
      ],
    });
    expect((await getBlob()).rev).toBe(before.rev);
  });

  it('an import writes holdings, flows and the portfolio; get_assets view holdings reads them; undo action undo reverts it', async () => {
    const before = (await getBlob()).blob;
    const r = await call('import_data', { action: 'holdings', holdings: { files: [FUNDS, TX] } });
    expect(r.isError).toBe(false);
    const { rev } = r.json<{ rev: number }>();
    const after = (await getBlob()).blob;
    expect(after.assets.portfolio).toBe(239840);
    expect(after.holdings!.flows!['11112222']).toMatchObject({ from: '2020-01-10', to: '2021-03-02' });
    // The figure also counts as confirmed in the month of the import.
    expect(Object.keys(after.touched ?? {})).toEqual(['assets.portfolio']);
    expect({ ...after, holdings: undefined, assets: before.assets, touched: before.touched }).toEqual({ ...before, holdings: undefined });

    const h = (await call('get_assets', { view: 'holdings' })).json<{ accounts: { id: string }[]; flows: { accountId: string; netDeposits: number }[]; portfolioFlows: { netDeposits: number } }>();
    expect(h.accounts.map((a) => a.id)).toEqual(['11112222']);
    expect(h.flows).toEqual([expect.objectContaining({ accountId: '11112222', netDeposits: 180000 })]);
    expect(h.portfolioFlows).toMatchObject({ netDeposits: 180000 });

    expect((await call('undo', { action: 'undo', revision: { rev } })).isError).toBe(false);
    expect((await getBlob()).blob).toEqual(before);
  });

  it('refused while a posting is due when the portfolio changes; a transactions-only import still goes', async () => {
    const b = fullFixture();
    b.savings[0].lastPostedMonth = addMonthsKey(osloMonthKey(), -1);
    await store(b);
    const dry = await call('import_data', { action: 'holdings', holdings: { files: [FUNDS], dryRun: true } });
    expect(dry.json<{ refused: string }>().refused).toMatch(/monthly_work action run/);
    const r = await call('import_data', { action: 'holdings', holdings: { files: [FUNDS] } });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/portfolio can only change once this month's automatic postings are done/);
    expect((await call('import_data', { action: 'holdings', holdings: { files: [TX] } })).isError).toBe(false);
  });

  it('refuses other formats and oversized text cleanly, saving nothing', async () => {
    const before = await getBlob();
    const bad = await call('import_data', { action: 'holdings', holdings: { files: [{ fileName: 'export_konto-1.csv', text: 'Dato;Beløp\n2026-01-01;5' }] } });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.text).toMatch(/is not a Nordnet/);
    const big = await call('import_data', { action: 'holdings', holdings: { files: [{ fileName: 'x_konto-1.csv', text: 'x'.repeat(2 * 1024 * 1024 + 1) }] } });
    expect(big.isError).toBe(true);
    expect((await getBlob()).rev).toBe(before.rev);
  });
});
