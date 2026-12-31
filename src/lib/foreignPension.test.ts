import { describe, it, expect } from 'vitest';
import {
  foreignAccountsBalance, foreignAccountsTotal, foreignPayouts, foreignTaxedWealth, foreignWealthByYear,
  payoutPeriodOver, readForeignPensions, withForeignAmount, type ForeignPension,
} from './foreignPension';
import { calcPensionIncomeTax } from './norwegianTax';
import { privatePensionBalance, projectPensionWealth } from './pension';
import { retirementIncomeInTodaysKroner, retirementIncomeTax } from './retirementIncome';

/** Small seeded generator, so a failure repeats. */
const seededRandom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

const account = (over: Partial<ForeignPension> = {}): ForeignPension => ({
  id: 'a', name: '401(k)', country: 'USA', kind: 'account', amount: 1_000_000, startAge: 67, growthRate: 5, payoutYears: 10, tax: 'pension', ...over,
});
const income = (over: Partial<ForeignPension> = {}): ForeignPension => ({
  id: 'i', name: 'State pension', country: 'UK', kind: 'income', amount: 5_000, per: 'month', startAge: 67, tax: 'pension', ...over,
});
// 46 years old in 2026, 21 years to 67.
const person = (foreignPensions: ForeignPension[], retirementAge = 67) => ({ birthYear: 1980, retirementAge, foreignPensions });

describe('foreignPayouts', () => {
  it('grows an account to the start age, splits it over the years and discounts it', () => {
    // 1 000 000 x 1.05^21 = 2 785 963; / 10 = 278 596; / 1.03^21 (1.860295) = 149 759.
    const [p] = foreignPayouts(person([account()]), 2026, 3);
    expect(p.status).toBe('paid');
    expect(p.annual).toBeCloseTo(149_759, -1);
  });

  it('takes a monthly pension times twelve, already in today\'s kroner', () => {
    expect(foreignPayouts(person([income()]), 2026, 3)[0]).toMatchObject({ annual: 60_000, status: 'paid' });
    expect(foreignPayouts(person([income({ per: 'year' })]), 2026, 3)[0].annual).toBe(5_000);
  });

  it('marks a row that starts after the retirement age as later', () => {
    const [i, a] = foreignPayouts(person([income({ startAge: 68 }), account({ startAge: 70 })]), 2026, 0);
    expect(i).toMatchObject({ status: 'later', annual: 60_000 });
    // 24 years of growth: 1.05^24 = 3.2251.
    expect(a.status).toBe('later');
    expect(a.annual).toBeCloseTo(322_510, -1);
  });

  it('counts an account paid out before retirement only while it lasts', () => {
    // From 60 over 10 years: 14 years of growth (1.05^14 = 1.979932), still paid at 67, discounted 21 years.
    const [p] = foreignPayouts(person([account({ startAge: 60 })]), 2026, 3);
    expect(p.annual).toBeCloseTo(197_993.2 / 1.03 ** 21, -1);
    // From 57 over 10 years: the last payment is at 66.
    expect(foreignPayouts(person([account({ startAge: 57 })]), 2026, 3)[0]).toMatchObject({ annual: 0, status: 'ended', endAge: 67 });
  });

  it('splits what is left over the years left when the payout has started', () => {
    // 70 years old, from 67 over 10 years: 7 payments left.
    const p = { birthYear: 1956, retirementAge: 67, foreignPensions: [account({ amount: 700_000 })] };
    expect(foreignPayouts(p, 2026, 3)[0]).toMatchObject({ annual: 100_000, status: 'paid' });
  });

  it('gives nothing without a birth year', () => {
    expect(foreignPayouts({ ...person([account()]), birthYear: 0 }, 2026, 3)).toEqual([]);
  });
});

describe('balances', () => {
  it('counts accounts only', () => {
    expect(foreignAccountsBalance([account(), income()])).toBe(1_000_000);
    expect(privatePensionBalance({ otpBalance: 10, ipsBalance: 5, foreignPensions: [account(), income()] })).toBe(1_000_015);
  });

  it('grows to the start age, then falls to 0 over the payout years', () => {
    const p = person([account({ startAge: 50, growthRate: 0 })]);
    expect([0, 4, 5, 9, 14, 20].map(y => foreignAccountsTotal(p, 2026, y))).toEqual([1_000_000, 1_000_000, 900_000, 500_000, 0, 0]);
    expect(foreignAccountsTotal(person([account()]), 2026, 2)).toBeCloseTo(1_102_500, 6);
  });

  it('keeps the balance of an account whose payout period is already over', () => {
    // 70 years old, paid from 55 over 10 years, and still a balance: the periods are wrong, not the money.
    const p = { birthYear: 1956, retirementAge: 67, foreignPensions: [account({ startAge: 55, growthRate: 0, inWealthTax: true })] };
    expect(foreignPayouts(p, 2026, 3)[0]).toMatchObject({ annual: 0, status: 'ended', endAge: 65 });
    expect([0, 1, 5].map(y => foreignAccountsTotal(p, 2026, y))).toEqual([1_000_000, 1_000_000, 1_000_000]);
    expect(foreignWealthByYear(p, 2026, 1)).toEqual([1_000_000, 1_000_000]);
    expect(payoutPeriodOver(p.foreignPensions[0], p.birthYear, 2026)).toBe(true);
    expect(payoutPeriodOver(account({ amount: 0, startAge: 55 }), 1956, 2026)).toBe(false);
    expect(payoutPeriodOver(account(), 1956, 2026)).toBe(false);
    expect(payoutPeriodOver(account({ startAge: 55 }), 0, 2026)).toBe(false);
  });

  it('counts in the wealth tax only when the account is marked', () => {
    const rows = [account(), account({ id: 'b', amount: 200_000, growthRate: 10, inWealthTax: true })];
    expect(foreignTaxedWealth(rows)).toBe(200_000);
    expect(foreignWealthByYear(person(rows), 2026, 2).map(Math.round)).toEqual([200_000, 220_000, 242_000]);
    expect(foreignWealthByYear(person([account()]), 2026, 2)).toEqual([]);
    expect(foreignWealthByYear(undefined, 2026, 2)).toEqual([]);
  });

  it('adds a foreign series to the projection only when there is an account', () => {
    const base = { otpBalance: 100, ipsBalance: 50, otpAnnualContribution: 0, ipsAnnualContribution: 0, otpGrowthRate: 0, ipsGrowthRate: 0, yearsToRetire: 1, startYear: 2026 };
    const without = projectPensionWealth(base);
    expect(without[0]).toEqual({ year: 2026, otp: 100, ips: 50, total: 150 });
    expect(projectPensionWealth({ ...base, foreign: person([income()]) })).toEqual(without);
    expect(projectPensionWealth({ ...base, foreign: person([account()]) })[1]).toEqual({ year: 2027, otp: 100, ips: 50, foreign: 1_050_000, total: 1_050_150 });
  });
});

describe('retirementIncomeTax', () => {
  const own = { folketrygdAnnual: 300_000, afpAnnual: 0, otpAnnualPayout: 0, ipsAnnualPayout: 0, yearsToRetire: 21, inflationPct: 3 };
  const run = (rows: ForeignPension[], region: 'no' | 'generic' = 'no') => {
    const foreign = foreignPayouts(person(rows), 2026, 3);
    const { gross } = retirementIncomeInTodaysKroner({ ...own, foreign });
    return { gross, ...retirementIncomeTax(gross, foreign, region, 30, 2026) };
  };
  const alone = calcPensionIncomeTax(300_000, 2026);

  it('is the plain pension tax without a row from abroad', () => {
    expect(run([])).toEqual({ gross: 300_000, tax: alone.totalTax, net: alone.netAnnual });
  });

  it('taxes a pension row together with the rest', () => {
    const r = run([income()]);
    expect(r.gross).toBe(360_000);
    expect(r.tax).toBeCloseTo(calcPensionIncomeTax(360_000, 2026).totalTax, 6);
  });

  it('counts a tax-free pension in the pension credit and the trygdeavgift (2026, by hand)', () => {
    // 300 000 of folketrygd alone: minstefradrag 75 400, personfradrag 114 540, so 110 060 x 22 % = 24 213.2;
    // trinnskatt (300 000 - 226 100) x 1.7 % = 1 256.3; trygdeavgift 5.1 % = 15 300; sum 40 769.5.
    // Credit 39 100 - (300 000 - 294 200) x 19.1 % = 37 992.2. Tax 2 777.3.
    expect(alone.totalTax).toBeCloseTo(2_777.3, 6);
    // With 200 000 tax-free the credit is reduced on 500 000 (skatteloven section 16-1 (3)):
    // 39 100 - 142 900 x 19.1 % - 62 900 x 6 % = 8 032.1, and trygdeavgift is 10 200 more:
    // 40 769.5 - 8 032.1 = 32 737.4, + 10 200 = 42 937.4.
    const r = run([income({ tax: 'free', per: 'year', amount: 200_000 })]);
    expect(r).toMatchObject({ gross: 500_000 });
    expect(r.tax).toBeCloseTo(42_937.4, 6);
    expect(r.net).toBeCloseTo(500_000 - 42_937.4, 6);
  });

  it('adds the typed percent to that, for a pension and for a pension account', () => {
    // 15 % of 200 000 = 30 000 on top of the 42 937.4 above.
    expect(run([income({ tax: 'percent', taxPct: 15, per: 'year', amount: 200_000 })]).tax).toBeCloseTo(72_937.4, 6);
    // Two million over 10 years, paid now: 0 % is a pension account the treaty exempts.
    const p = { birthYear: 1959, retirementAge: 67, foreignPensions: [account({ amount: 2_000_000, tax: 'percent', taxPct: 0 })] };
    const foreign = foreignPayouts(p, 2026, 3);
    expect(retirementIncomeTax(500_000, foreign, 'no', 30, 2026).tax).toBeCloseTo(42_937.4, 6);
  });

  it('keeps a tax-free account outside: a withdrawal is not pension', () => {
    const r = run([account({ tax: 'free' })]);
    expect(r.tax).toBeCloseTo(alone.totalTax, 6);
    expect(r.net).toBeCloseTo(r.gross - alone.totalTax, 6);
  });

  it('takes only the percent of an account that counts in the wealth tax: it is not pension', () => {
    // Two million over 10 years, paid now = 200 000 a year; 15 % = 30 000 on top of the tax on folketrygd alone.
    const pay = (over: Partial<ForeignPension>) => foreignPayouts(
      { birthYear: 1959, retirementAge: 67, foreignPensions: [account({ amount: 2_000_000, tax: 'percent', taxPct: 15, ...over })] }, 2026, 3);
    const own = pay({ inWealthTax: true });
    expect(own[0]).toMatchObject({ annual: 200_000, notPension: true });
    expect(retirementIncomeTax(500_000, own, 'no', 30, 2026).tax).toBeCloseTo(alone.totalTax + 30_000, 6);
    // Without the mark it stays pension: 42 937.4 + 30 000.
    expect(pay({})[0]).not.toHaveProperty('notPension');
    expect(retirementIncomeTax(500_000, pay({}), 'no', 30, 2026).tax).toBeCloseTo(72_937.4, 6);
    // Marked but taxed as other pension: the user said pension.
    expect(pay({ tax: 'pension', inWealthTax: true })[0]).not.toHaveProperty('notPension');
  });

  it('gives no credit without a pension taxed here', () => {
    // Only 200 000 from abroad, tax-free: the trygdeavgift alone.
    const foreign = foreignPayouts(person([income({ tax: 'free', per: 'year', amount: 200_000 })]), 2026, 3);
    expect(retirementIncomeTax(200_000, foreign, 'no', 30, 2026)).toEqual({ tax: 10_200, net: 189_800 });
  });

  it('leaves a later row out of the income', () => {
    expect(run([income({ startAge: 70 })]).gross).toBe(300_000);
  });

  it('uses the flat rate in the generic region', () => {
    // 30 % of 300 000; the tax-free 60 000 is added after.
    expect(run([income({ tax: 'free' })], 'generic')).toMatchObject({ tax: 90_000, net: 270_000 });
  });
});

describe('readForeignPensions', () => {
  it('repairs bad figures and drops rows without an id', () => {
    const [r] = readForeignPensions([
      { id: 'x', amount: '1 000,5', startAge: 99, growthRate: 'x', payoutYears: NaN, tax: 'other', inWealthTax: 'yes' }, { name: 'no id' }, null, 5,
    ]);
    expect(r).toEqual({ id: 'x', name: '–', country: '–', kind: 'account', amount: 1000.5, startAge: 80, growthRate: 5, payoutYears: 10, tax: 'pension' });
    expect(readForeignPensions('x')).toEqual([]);
  });

  it('keeps a well-formed row as it is', () => {
    const rows = [account({ inWealthTax: true, currency: 'USD', foreignAmount: 95_000 }), income({ tax: 'percent', taxPct: 15 })];
    expect(readForeignPensions(rows)).toEqual(rows);
  });

  it('gives finite, non-negative figures for any row', () => {
    const rnd = seededRandom(7);
    const junk = [NaN, Infinity, -5, '', 'x', null, undefined, '12', 40, 67, 1e6];
    const pick = () => junk[Math.floor(rnd() * junk.length)];
    for (let n = 0; n < 2000; n++) {
      const p = {
        birthYear: 1930 + Math.floor(rnd() * 90), retirementAge: 62 + Math.floor(rnd() * 14),
        foreignPensions: [{
          id: 'x', kind: rnd() < 0.5 ? 'account' : 'income', amount: pick(), per: pick(), startAge: pick(),
          growthRate: pick(), payoutYears: pick(), tax: rnd() < 0.5 ? 'percent' : pick(), taxPct: pick(), inWealthTax: rnd() < 0.5,
        }] as unknown as ForeignPension[],
      };
      const payouts = foreignPayouts(p, 2026, 3);
      const { gross } = retirementIncomeInTodaysKroner({ folketrygdAnnual: 0, afpAnnual: 0, otpAnnualPayout: 0, ipsAnnualPayout: 0, yearsToRetire: 0, inflationPct: 3, foreign: payouts });
      const { tax, net } = retirementIncomeTax(gross, payouts, 'no', 22, 2026);
      for (const v of [foreignAccountsTotal(p, 2026, n % 60), gross, tax, net, ...payouts.map(x => x.annual), ...foreignWealthByYear(p, 2026, 60)]) {
        expect(Number.isFinite(v) && v > -1e-6, `${v} for ${JSON.stringify(p)}`).toBe(true);
      }
    }
  }, 30_000);
});

it('withForeignAmount changes one row', () => {
  expect(withForeignAmount([account(), income()], 'a', 5).map(r => r.amount)).toEqual([5, 5_000]);
  expect(withForeignAmount(undefined, 'a', 5)).toEqual([]);
});
