import { describe, it, expect, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';

// The write runs against this blob in memory, never a server.
const blob: ExportPayload = structuredClone(fullFixture());
vi.mock('./client', async (orig) => ({
  ...(await orig<typeof import('./client')>()),
  applyMutation: (mutate: (b: ExportPayload) => ExportPayload) => { mutate(blob); return Promise.resolve({ rev: 1 }); },
}));

const { registerWriteTools } = await import('./tools/write');
type Handler = (args: Record<string, unknown>) => Promise<unknown>;
const handlers = new Map<string, Handler>();
registerWriteTools({ registerTool: (name: string, _def: unknown, h: Handler) => { handlers.set(name, h); } } as unknown as McpServer);

describe('ids of the bonus and overtime rows the MCP server adds', () => {
  // The OTP record reads when a row was made from its id (see otpRecordOf), as the app makes them.
  it('hold the time they were made, as the app\'s ids do', async () => {
    const before = Date.now();
    await handlers.get('add_bonus')!({ date: '2026-03-15', amount: 10_000, type: 'annual' });
    await handlers.get('add_overtime')!({ date: '2026-03-20', amount: 2_000 });
    const bonus = blob.bonuses!.at(-1)!.id;
    const overtime = blob.overtime!.at(-1)!.id;
    expect(bonus).toMatch(/^bon-[0-9a-z]+-[0-9a-z]+$/);
    expect(overtime).toMatch(/^ot-[0-9a-z]+-[0-9a-z]+$/);
    for (const id of [bonus, overtime]) {
      expect(parseInt(id.split('-')[1], 36)).toBeGreaterThanOrEqual(before);
    }
  });
});
