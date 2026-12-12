// The eval's start data, made once and copied into every trial:
// mcp/fixture.ts (every saved field filled, fixed dates) plus an owned company
// and a company plan. It goes in through the server, and is then saved again in
// the form the MCP reads it (the read-side migrations applied), so a trial's
// first write is undoable and carries no migration noise. The read tools run
// once against it, which fills the inflation cache. Demo data only.

import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { fullFixture } from '../fixture';
import { startServer, dispose } from './server';

export const START_DIR = join(import.meta.dirname, '.out', 'start');

export function startBlob(): ExportPayload {
  const blob = fullFixture();
  const holding = { id: 'co1', name: 'Alex Holding AS', form: 'AS' as const, role: 'holding' as const, equity: 500000, annualResult: 40000, accountsYear: 2025 };
  const operating = { id: 'co2', name: 'Alex Consulting AS', form: 'AS' as const, role: 'operating' as const, equity: 300000, annualResult: 250000, accountsYear: 2025 };
  blob.companies = {
    companies: [holding, operating],
    others: [],
    links: [
      { owner: 'me', company: 'co1', pct: 100 },
      { owner: 'co1', company: 'co2', pct: 100 },
    ],
    plans: [
      {
        id: 'pl1',
        name: 'Plan B',
        companies: [structuredClone(holding), structuredClone(operating)],
        others: [],
        links: [
          { owner: 'me', company: 'co1', pct: 100 },
          { owner: 'co1', company: 'co2', pct: 100 },
        ],
      },
    ],
  };
  return blob;
}

/**
 * Build the start data in START_DIR (again when `force`), on `port`: the MCP
 * client keeps the first HEADROOM_URL it reads, so the caller passes the port
 * its own servers use.
 */
export async function buildStartData(port: number, force = false): Promise<string> {
  if (existsSync(START_DIR) && !force) return START_DIR;
  const s = await startServer(undefined, port);
  try {
    await s.store(startBlob());
    process.env.HEADROOM_URL = s.base;
    process.env.HEADROOM_EVAL = '1';
    const { getData } = await import('../client');
    await s.store((await getData()).blob);
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createServer } = await import('../createServer');
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(a);
    const c = new Client({ name: 'eval-start', version: '1' });
    await c.connect(b);
    for (const t of (await c.listTools()).tools) {
      if (!t.annotations?.readOnlyHint || t.inputSchema.required?.length) continue;
      await c.callTool({ name: t.name, arguments: {} });
    }
    await c.close();
    await s.stop();
    rmSync(START_DIR, { recursive: true, force: true });
    cpSync(s.dir, START_DIR, { recursive: true });
    return START_DIR;
  } finally {
    await dispose(s);
  }
}
