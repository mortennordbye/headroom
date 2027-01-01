// @vitest-environment happy-dom
// The overtime and on-call lines of an imported Visma payslip: which are saved
// by default, the line the user fills in, and a second import.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BonusEntry, JobEntry, OvertimeEntry } from '../context/FinanceContext';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const im = t.salary.importPayslip;
const JOB: JobEntry = { id: 'j', startDate: '2024-01', endDate: null, employer: 'Eksempel', role: 'R', contractedHoursPerWeek: 37.5 };
const ctx = {
  t, lang: 'nb' as const, formatCurrency: (n: number) => `${n} kr`, payslips: {}, setPayslip: vi.fn(), setMonthlyIncomeForMonth: vi.fn(),
  dailyTransactions: [], setDailyTransactions: vi.fn(), labelRules: [], internalTransferIds: new Set<string>(),
  jobs: [JOB], bonuses: [] as BonusEntry[], payday: 0,
  overtime: [] as OvertimeEntry[],
  addPayslipPay: vi.fn((pay: { bonuses: Omit<BonusEntry, 'id'>[]; overtime: Omit<OvertimeEntry, 'id'>[] }) => {
    ctx.overtime = [...ctx.overtime, ...pay.overtime.map((e, i) => ({ ...e, id: `o${ctx.overtime.length + i}` }))];
  }),
};
const SLIP = (pay: string[]) => [
  'Eksempel', 'Lønnsslipp', 'AS', 'Lønnskjøring 2026-10', 'Utbetalingsdato 20.10.2026', 'Timesats 300,00',
  'S Beskrivelse Antall Sats Beløp Hittil i år', '1 Fastlønn 50 000,00 50 000,00 500 000,00', ...pay,
  'Bruttolønn 60 000,00', 'Nettolønn 40 000,00', 'Copyright © Visma',
];
let pages: string[][] = [];
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
vi.mock('../lib/payslip/extractPdfText', () => ({ extractPayslipPages: () => Promise.resolve(pages), renderPdfPage: () => Promise.resolve(null) }));
const { default: PayslipImportModal } = await import('./PayslipImportModal');

let host: HTMLDivElement;
let root: Root | null = null;
const open = async (...pay: string[]) => {
  pages = [SLIP(pay)];
  if (root) act(() => root!.unmount());
  root = createRoot(host);
  act(() => root!.render(<PayslipImportModal onClose={() => {}} />));
  const file = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(file, 'files', { value: [new File([''], 'slip.pdf')] });
  act(() => { file.dispatchEvent(new Event('change', { bubbles: true })); });
  // The reader is loaded and read in a few promise steps.
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).toContain(im.overtimeTitle);
  });
};
const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const hint = (label: string) => document.getElementById(field(label).getAttribute('aria-describedby')!)!.textContent;
const type = (label: string, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(label), value);
  field(label).dispatchEvent(new Event('input', { bubbles: true }));
});
const save = () => act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === im.importAction)!.click());
/** The rows the import saved, in one call. */
const savedRows = () => { expect(ctx.addPayslipPay).toHaveBeenCalledTimes(1); return ctx.addPayslipPay.mock.calls[0][0]; };

beforeEach(() => {
  ctx.jobs = [JOB];
  ctx.overtime = [];
  ctx.addPayslipPay.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { act(() => root?.unmount()); root = null; host.remove(); });

const ON_CALL = '1 On-Call support 24/7 100,00 60,00 6 000,00 30 000,00';
const OVERTIME = '1 Overtid 50 % 4,00 450,00 1 800,00 1 800,00';

describe('the overtime lines of a payslip', () => {
  it('are saved outside the budget income, time on call with no hours worked', async () => {
    await open(ON_CALL, OVERTIME);
    save();
    const common = { date: '2026-10-20', jobId: 'j', includeInBudget: false };
    expect(savedRows().overtime).toEqual([
      { ...common, kind: 'onCall', hours: 0, amount: 6000, notes: 'On-Call support 24/7 (antall 100)' },
      { ...common, hours: 4, amount: 1800, notes: 'Overtid 50 %' },
    ]);
    expect(ctx.setMonthlyIncomeForMonth).toHaveBeenCalledWith('2026-10', 40000);
  });

  it('are not saved on a second import', async () => {
    await open(ON_CALL, OVERTIME);
    save();
    ctx.addPayslipPay.mockClear();
    await open(ON_CALL, OVERTIME);
    expect(field('Overtid 50 %').disabled).toBe(true);
    save();
    expect(savedRows().overtime).toEqual([]);
  });

  it('are left out when the user removes the tick', async () => {
    await open(OVERTIME);
    act(() => field('Overtid 50 %').click());
    save();
    expect(savedRows().overtime).toEqual([]);
  });

  it('start without a tick for on-call that the job already counts per year', async () => {
    ctx.jobs = [{ ...JOB, onCallAnnual: 24000 }];
    await open(ON_CALL, OVERTIME);
    expect(field('On-Call support 24/7').checked).toBe(false);
    expect(document.body.textContent).toContain(im.onCallCoveredHint);
    save();
    expect(savedRows().overtime.map((e) => e.amount)).toEqual([1800]);
  });

  it('wait for the hours when the slip has none, and take a corrected amount', async () => {
    await open('1 Overtid 2 500,00 12 500,00');
    const hours = `${t.salary.overtimeHours}, Overtid`;
    const amount = `${t.salary.overtimeAmount}, Overtid`;
    expect(field('Overtid').disabled).toBe(true);
    type(hours, '5,5');
    expect(field('Overtid').checked).toBe(true);
    type(amount, 'x');
    expect(field('Overtid').checked).toBe(false);
    type(amount, '2400');
    save();
    expect(savedRows().overtime.map((e) => [e.hours, e.amount])).toEqual([[5.5, 2400]]);
    // The next import has the slip's own figure against the corrected one: plain text, no fields.
    await open('1 Overtid 2 500,00 12 500,00');
    expect(field(hours)).toBeNull();
    expect(hint('Overtid')).toBe(im.overtimeDiffersHint.replace('{amount}', '2400 kr').replace('{slip}', '2500 kr').replace('{month}', 'oktober 2026'));
  });

  it('start without a tick when a correction is left, and warn with its amount', async () => {
    await open(OVERTIME, '1 Overtid korreksjon -500,00 1 300,00', '1 Kvartalsbonus 900,00 900,00', '1 Bonus korreksjon -100,00 800,00');
    const warnings = [...document.querySelectorAll('[role=status]')].map((p) => p.textContent);
    expect(warnings).toEqual(['Bonus korreksjon', 'Overtid korreksjon'].map((text, i) =>
      im.correctionHint.replace('{text}', text).replace('{amount}', ['-100 kr', '-500 kr'][i])));
    save();
    expect(savedRows().overtime).toEqual([]);
    expect(savedRows().bonuses).toEqual([]);
  });

  it('can be ticked by hand when a correction is left', async () => {
    await open(OVERTIME, '1 Overtid korreksjon -500,00 1 300,00');
    act(() => field('Overtid 50 %').click());
    save();
    expect(savedRows().overtime).toHaveLength(1);
  });

  it('name the employer, and tie the hint to the tick and the fields', async () => {
    await open(OVERTIME, '1 Overtid 2 500,00 12 500,00');
    expect(hint('Overtid 50 %')).toBe(im.overtimeSaveHint.replace('{date}', '20.10.2026').replace('{employer}', 'Eksempel'));
    expect(hint('Overtid')).toBe(im.overtimeUnreadHint);
    await open(ON_CALL);
    expect(hint('On-Call support 24/7')).toBe(`${im.onCallSaveHint.replace('{date}', '20.10.2026').replace('{employer}', 'Eksempel')} ${im.onCallHoursHint}`);
    await open('1 Overtid 2 500,00 12 500,00');
    expect(hint(`${t.salary.overtimeHours}, Overtid`)).toBe(im.overtimeUnreadHint);
  });

  it('show the covered warning once a line can be saved, and both for on-call', async () => {
    ctx.jobs = [{ ...JOB, onCallAnnual: 24000 }];
    await open('1 Utrykning 2 500,00 12 500,00', '1 Vakttillegg 2 000,00 9 000,00');
    expect(hint('Utrykning')).toBe(im.overtimeUnreadHint);
    type(`${t.salary.overtimeHours}, Utrykning`, '3');
    expect(hint('Utrykning')).toBe(im.onCallCoveredHint);
    expect(hint('Vakttillegg')).toBe(`${im.onCallUnreadHint} ${im.onCallCoveredHint}`);
  });
});
