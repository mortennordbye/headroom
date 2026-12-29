import { describe, it, expect } from 'vitest';
import { inQuietHours, planPushes, reminderInputs, type PushDevice } from './reminderPush';
import { wallFrom } from './reminders';

const at = (d: number, h: number, mi = 0) => wallFrom(2026, 12, d, h, mi);

// Payslip due since 21 Nov (payday 20, November missing); the others are fresh.
const blob = {
  lang: 'nb',
  payday: 20,
  payslips: { '2026-10': {} },
  skatteetaten: { importedAt: '2026-11-12', lastMonth: '2026-11', settlements: [] },
  holdings: { provider: 'nordnet', importedAt: '2026-12-01', accounts: [], history: [] },
};

const device = (over: Partial<PushDevice> = {}): PushDevice => ({ endpoint: 'https://push.example/a', quietStart: null, quietEnd: null, sent: {}, ...over });

describe('inQuietHours', () => {
  it('handles a window inside one day and one across midnight', () => {
    expect(inQuietHours(at(7, 12), '09:00', '17:00')).toBe(true);
    expect(inQuietHours(at(7, 17), '09:00', '17:00')).toBe(false);
    expect(inQuietHours(at(7, 23), '22:00', '07:00')).toBe(true);
    expect(inQuietHours(at(7, 6, 59), '22:00', '07:00')).toBe(true);
    expect(inQuietHours(at(7, 7), '22:00', '07:00')).toBe(false);
  });

  it('no window when missing, malformed or equal', () => {
    expect(inQuietHours(at(7, 12), null, null)).toBe(false);
    expect(inQuietHours(at(7, 12), '12:00', '12:00')).toBe(false);
    expect(inQuietHours(at(7, 12), '9', '17:00')).toBe(false);
  });
});

describe('reminderInputs', () => {
  it('reads a stored blob and survives junk', () => {
    const r = reminderInputs(blob);
    expect(r.sources.payday).toBe(20);
    expect(r.sources.payslipMonths).toEqual(['2026-10']);
    expect(r.providerName).toBe('Nordnet');
    expect(reminderInputs(null).sources).toEqual({ payday: 0, payslipMonths: [], skatteetaten: null, holdings: { importedAt: undefined, provider: undefined }, cards: [] });
    expect(planPushes({ debts: [null, 3], dailyTransactions: ['x', {}], accountLabels: [] }, [device()], at(7, 12))).toEqual([]);
  });
});

describe('planPushes for a card bill', () => {
  const row = (id: string, date: string, amount: number, o = {}) => ({ id, date, amount, description: 'x', kind: 'expense', account: 'c', accountType: 'CARD', ...o });
  const cardBlob = {
    lang: 'nb',
    debts: [{ id: 'd', name: 'Visa', type: 'credit_card', balance: 0, rate: 0, minPayment: 0, revolving: true, bankAccount: 'c', paymentDay: 11 }],
    dailyTransactions: [row('z', '2026-10-20', 50), row('y', '2026-11-11', 50, { kind: 'income', segment: 'transfer' }), row('a', '2026-11-02', 500)],
  };
  it('goes out two days before the payment day, without the amount', () => {
    expect(planPushes(cardBlob, [device()], at(7, 8))).toEqual([]);
    const [m] = planPushes(cardBlob, [device()], at(12, 9));
    expect(m).toMatchObject({ id: 'card', period: '2026-12-09', title: 'Visa skal betales', body: 'Visa: betalingsdag 11. desember. Regningen er ikke betalt.', url: '/#reminder=card' });
  });
  it('stays quiet once it is paid', () => {
    const paid = { ...cardBlob, dailyTransactions: [...cardBlob.dailyTransactions, row('b', '2026-12-10', 500, { kind: 'income', segment: 'transfer' })] };
    expect(planPushes(paid, [device()], at(12, 9))).toEqual([]);
  });
});

describe('planPushes', () => {
  it('sends a due reminder once per period, with the shared words and a deep link', () => {
    const msgs = planPushes(blob, [device()], at(7, 12));
    expect(msgs).toEqual([{
      endpoint: 'https://push.example/a',
      id: 'payslip',
      period: '2026-11-21',
      day: '2026-12-07',
      title: 'Lønnsslippen for november mangler',
      body: 'Lønningsdag var 20. november. Ingen lønnsslipp er lagt inn.',
      url: '/#reminder=payslip',
      tag: 'headroom-reminder-payslip',
    }]);
    const sent = { payslip: { period: '2026-11-21', day: '2026-12-07' } };
    expect(planPushes(blob, [device({ sent })], at(8, 12))).toEqual([]);
  });

  it('waits for the end of a device\'s quiet hours; other devices still get it', () => {
    const quiet = device({ endpoint: 'https://push.example/q', quietStart: '22:00', quietEnd: '07:00' });
    expect(planPushes(blob, [quiet, device()], at(7, 23)).map((m) => m.endpoint)).toEqual(['https://push.example/a']);
    expect(planPushes(blob, [quiet], at(8, 7)).map((m) => m.endpoint)).toEqual(['https://push.example/q']);
  });

  it('uses English when the app is in English', () => {
    expect(planPushes({ ...blob, lang: 'en' }, [device()], at(7, 12))[0].title).toBe('The payslip for November is missing');
  });

  it('sends nothing without devices, for an off reminder, or a skipped period', () => {
    expect(planPushes(blob, [], at(7, 12))).toEqual([]);
    const off = { ...blob, reminders: { items: { payslip: { on: false, when: 'afterPayday', n: 1, time: '09:00', repeat: false } } } };
    expect(planPushes(off, [device()], at(7, 12))).toEqual([]);
    const skipped = { ...blob, reminders: { skipped: { payslip: '2026-11-21' } } };
    expect(planPushes(skipped, [device()], at(7, 12))).toEqual([]);
  });
});
