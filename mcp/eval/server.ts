// A throwaway Headroom server for the eval: its own DATA_DIR and port, never
// live data. The morning monthly work, backups and bank sync are off, so the
// only writes in a trial are the ones the model makes.

import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { freePort } from '../freePort';

export const REPO = join(import.meta.dirname, '..', '..');
/** Ports of real instances on this machine. The eval never uses them. */
const FORBIDDEN_PORTS = new Set([8080, 3001]);

export interface EvalServer {
  base: string;
  port: number;
  dir: string;
  getBlob(): Promise<{ blob: ExportPayload; rev: number }>;
  store(blob: ExportPayload): Promise<number>;
  stop(): Promise<void>;
}

/** A free port that is not one of a real instance. */
export async function evalPort(): Promise<number> {
  let port = await freePort();
  while (FORBIDDEN_PORTS.has(port)) port = await freePort();
  return port;
}

/** Start a server on a copy of `fromDir` (or an empty folder), on `port` or a free one. */
export async function startServer(fromDir?: string, fixedPort?: number): Promise<EvalServer> {
  const dir = mkdtempSync(join(tmpdir(), 'hr-eval-'));
  if (fromDir) cpSync(fromDir, dir, { recursive: true });
  const port = fixedPort ?? (await evalPort());
  if (FORBIDDEN_PORTS.has(port)) throw new Error(`port ${port} belongs to a real instance`);
  const base = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn('node', ['server/index.js'], {
    cwd: REPO,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATA_DIR: dir,
      PORT: String(port),
      BIND_HOST: '127.0.0.1',
      MONTHLY_WORK_DAILY: '0',
      BACKUP_INTERVAL_HOURS: '0',
      BANK_SYNC_INTERVAL_HOURS: '0',
    },
    stdio: 'ignore',
  });
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (i > 150) {
      proc.kill();
      throw new Error('the throwaway server did not start');
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const getBlob = async () => {
    const res = await fetch(`${base}/api/data`);
    return { blob: (await res.json()) as ExportPayload, rev: Number(res.headers.get('x-data-rev') ?? 0) };
  };
  return {
    base,
    port,
    dir,
    getBlob,
    async store(blob) {
      const { rev } = await getBlob();
      const res = await fetch(`${base}/api/data`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-data-rev': String(rev) },
        body: JSON.stringify(blob),
      });
      if (!res.ok) throw new Error(`store failed (${res.status}): ${await res.text()}`);
      return Number(res.headers.get('x-data-rev') ?? 0);
    },
    async stop() {
      await new Promise<void>((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
        proc.once('exit', () => resolve());
        proc.kill();
      });
    },
  };
}

/** Stop the server and delete its folder. */
export async function dispose(s: EvalServer) {
  await s.stop();
  rmSync(s.dir, { recursive: true, force: true });
}
