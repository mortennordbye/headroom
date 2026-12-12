import { describe, it, expect, vi } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';

// The write runs against this blob in memory, never a server.
const blob: ExportPayload = structuredClone(fullFixture());
vi.mock('./client', async (orig) => ({
  ...(await orig<typeof import('./client')>()),
  applyMutation: (mutate: (b: ExportPayload) => ExportPayload) => { mutate(blob); return Promise.resolve({ rev: 1 }); },
}));

const { areaTools } = await import('./areas/build');
const { AREAS } = await import('./areas');
const handlerOf = (name: string) => areaTools(AREAS).find((t) => t.name === name)!.handler;
const editIncome = handlerOf('edit_income');

describe('ids of the bonus and overtime rows the MCP server adds', () => {
  // The OTP record reads when a row was made from its id (see otpRecordOf), as the app makes them.
  it('hold the time they were made, as the app\'s ids do', async () => {
    const before = Date.now();
    await editIncome({ action: 'create', bonus: { date: '2026-03-15', amount: 10_000, type: 'annual' } });
    await editIncome({ action: 'create', overtime: { date: '2026-03-20', hours: 2, amount: 2_000 } });
    const bonus = blob.bonuses!.at(-1)!.id;
    const overtime = blob.overtime!.at(-1)!.id;
    expect(bonus).toMatch(/^bon-[0-9a-z]+-[0-9a-z]+$/);
    expect(overtime).toMatch(/^ot-[0-9a-z]+-[0-9a-z]+$/);
    for (const id of [bonus, overtime]) {
      expect(parseInt(id.split('-')[1], 36)).toBeGreaterThanOrEqual(before);
    }
  });

  it('of residences and second-home scenarios keep the prefix the app gives them', async () => {
    const editResidences = handlerOf('edit_residences');
    await editResidences({ action: 'create', residence: { address: 'Testveien 1' } });
    await editResidences({ action: 'create', second_home_scenario: { mortgageRatePct: 5 } });
    expect(blob.residences!.at(-1)!.id).toMatch(/^res-[0-9a-z]+-[0-9a-z]+$/);
    expect(blob.secondHomeScenarios!.at(-1)!.id).toMatch(/^sh-[0-9a-z]+-[0-9a-z]+$/);
  });
});
