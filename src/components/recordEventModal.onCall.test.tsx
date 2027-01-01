// @vitest-environment happy-dom
// An overtime row can be on-call pay: an edit keeps it, and the user can set it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { OvertimeEntry } from '../context/FinanceContext';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const ctx = {
  t, lang: 'nb' as const, region: 'no', formatCurrency: (n: number) => `${n} kr`,
  jobs: [{ id: 'j', startDate: '2024-01', endDate: null, employer: 'Eksempel', role: 'R', contractedHoursPerWeek: 37.5 }],
  salaries: [], bonuses: [], billedHours: [], overtime: [] as OvertimeEntry[], addOvertime: vi.fn(), updateOvertime: vi.fn(),
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { default: RecordEventModal } = await import('./RecordEventModal');

const ROW: OvertimeEntry = { id: 'o', date: '2026-10-20', hours: 0, amount: 6000, jobId: 'j', kind: 'onCall' };
let host: HTMLDivElement;
let root: Root;
const open = (entry: OvertimeEntry) => act(() => root.render(<RecordEventModal target={{ kind: 'overtime', entry }} onClose={() => {}} />));
const press = (label: string, within: ParentNode = document) => act(() =>
  [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click());
const saved = () => { press(t.save); return ctx.updateOvertime.mock.calls.at(-1)![1] as OvertimeEntry; };
const onCallGroup = () => document.querySelector('[aria-labelledby="re-oc"]')!;

beforeEach(() => {
  ctx.updateOvertime.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('on-call pay in the record dialog', () => {
  it('stays on-call on an edit', () => {
    open(ROW);
    expect(saved()).toMatchObject({ kind: 'onCall', amount: 6000, hours: 0 });
  });

  it('can be set and cleared', () => {
    open({ ...ROW, kind: undefined });
    press(t.salary.includeInBudgetYes, onCallGroup());
    expect(saved().kind).toBe('onCall');
    press(t.salary.includeInBudgetNo, onCallGroup());
    expect(saved().kind).toBeUndefined();
  });
});
