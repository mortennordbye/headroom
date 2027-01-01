// Norwegian salary has two predictable month-level cash swings that a flat
// "same net every month" projection misses:
//
//  - **June (feriepenger):** holiday pay is paid out, and no ordinary tax is
//    withheld that month ("skattefri juni"). It is the big positive spike.
//  - **December (halv skatt):** only half the ordinary tax is withheld, so
//    take-home is higher than a normal month.
//
// This module reshapes a single flat monthly-net figure into a seasonal series
// **without changing the annual total** — the June and December boosts are
// recovered from the 10 ordinary months, so the year still sums to the same net
// (June and December stay clean spikes rather than clawing back each other). It is a
// deliberate estimate for the cashflow projection, not a payslip: feriepenger is
// approximated as `sats% × current gross` (real feriepenger is based on the
// prior year's earnings) and the accrual is spread evenly. A real imported
// payslip for a month always wins over this estimate (see `monthlyCashflow`).
//
// Pure + unit-tested; keep the arithmetic here, not inline in components.

export interface FeriepengerConfig {
  /** Current gross annual salary — the base for the feriepenger estimate. */
  grossAnnual: number;
  /** Holiday-pay rate as a percent of gross (e.g. 12 for the 5-week rate). */
  feriepengesatsPct: number;
  /**
   * The year's income tax on that gross (holiday pay above salary included,
   * the budget's deductions applied): the December half trekk is half a month
   * of it. Not backed out of the flat net, which also holds the holiday-pay
   * surplus and has the IPS contribution taken off.
   */
  taxAnnual: number;
}

/**
 * The seasonally-adjusted net income for `monthKey`, given the flat monthly net
 * the app already computes. Net-neutral over a calendar year by construction.
 * Returns `flatNet` unchanged when there is no salary data to shape from.
 */
export function feriepengerMonthlyNet(
  monthKey: string,
  flatNet: number,
  config: FeriepengerConfig,
): number {
  if (!Number.isFinite(flatNet)) return flatNet;
  const grossAnnual = Math.max(0, config.grossAnnual);
  if (grossAnnual <= 0) return flatNet;

  const month = Number(monthKey.slice(5, 7));
  if (!Number.isFinite(month) || month < 1 || month > 12) return flatNet;

  if (month === 6) {
    // Feriepenger is paid as a June lump, no tax withheld → the big spike.
    const feriepenger = grossAnnual * (Math.max(0, config.feriepengesatsPct) / 100);
    return flatNet + feriepenger;
  }

  // December withholds only half the ordinary tax ("halv skatt"), so take-home
  // is higher by half a month's tax.
  const taxAnnual = Number.isFinite(config.taxAnnual) ? Math.max(0, config.taxAnnual) : 0;
  const decBoost = taxAnnual / 24;
  if (month === 12) return flatNet + decBoost;

  // The 10 ordinary months carry both boosts back (net-neutral over the year):
  // the feriepenger lump was withheld a little each month, and the December
  // half-trekk is recovered here too.
  const feriepenger = grossAnnual * (Math.max(0, config.feriepengesatsPct) / 100);
  return flatNet - feriepenger / 10 - decBoost / 10;
}

/**
 * Holiday pay above the salary it replaces, for income year `year`: the
 * feriepenger paid in June (sats × last year's salary) minus the feriefratrekk
 * taken from June's salary for the holiday weeks (5 weeks on the 12% rate, 6 on
 * 14.3%, 25 virkedager on the 10.2% minimum). It is taxable income on top of
 * the 12 months of salary, which is why Skatteetaten's trekk tables annualise
 * monthly pay by 12.12 rather than 12. Usually ~2% of salary; negative after a
 * large raise (this year's fratrekk outgrows last year's base).
 *
 * `grossFor(monthKey)` is the gross annual salary in a month, as from one
 * employer that never ends. With jobs that end, use `holidayPayYear`, which
 * splits the base per job. Returns 0 for a non-positive sats.
 */
export function feriepengerSurplus(year: number, grossFor: (monthKey: string) => number, satsPct: number): number {
  return holidayPayYear(year, (k) => [{ jobId: '', gross: grossFor(k) }], satsPct).surplus;
}

/** One job's gross annual pay in a month, for the holiday-pay split. */
export interface JobGross {
  jobId: string;
  /** Gross annual pay from this job that month (base + on-call). */
  gross: number;
  /** Last month worked ('YYYY-MM', inclusive), or null while the job goes on. */
  endDate?: string | null;
}

/** One payment outside the salary that gives holiday pay (overtime, commission, bonus), for the holiday-pay split. */
export interface JobExtraPay {
  /** The employment, as `JobGross.jobId`. */
  jobId: string;
  /** The month it was paid ('YYYY-MM'). */
  month: string;
  /** Gross kr. */
  amount: number;
  /** Last month worked ('YYYY-MM', inclusive), or null while the job goes on. */
  endDate?: string | null;
}

/** Holiday pay an employer pays when the job ends (ferieloven § 11 (3)). */
export interface HolidayExitPayout {
  jobId: string;
  /** The exit month ('YYYY-MM'): the job's last month. */
  month: string;
  amount: number;
  /** Earned last year (opptjeningsår), paid in the ferieår: withholding-free on most cards. */
  lastYearPart: number;
  /** Earned and paid this year: withheld like other one-off pay. */
  thisYearPart: number;
}

/** Holiday pay cash for one income year, split per job. */
export interface HolidayPayYear {
  /** Holiday pay above the salary it replaces: `junePay + exitTotal - juneDeduction`. */
  surplus: number;
  /** Holiday pay the June jobs pay that month, each on what it paid you last year. */
  junePay: number;
  /** The feriefratrekk the June jobs take from June's salary for the holiday weeks. */
  juneDeduction: number;
  /** Holiday pay paid at exit by jobs that end this year, in the exit month. */
  exitPayouts: HolidayExitPayout[];
  /** Sum of `exitPayouts`. */
  exitTotal: number;
  /** How much of the June deduction the June holiday pay does not cover (0 when it does). */
  deductionGap: number;
  /** A job ended this year or last year and a job that started after it went on: a job change. */
  jobChange: boolean;
}

/**
 * Holiday pay for income year `year`, split per job. Each employer pays holiday
 * pay on what *it* paid you in the opptjeningsår (ferieloven § 10 (1):
 * "Feriepenger fra arbeidsgiver beregnes på grunnlag av arbeidsvederlag som er
 * utbetalt i opptjeningsåret", https://lovdata.no/lov/1988-04-29-21/§10):
 *
 *  - A job you have in June pays holiday pay that month on its own pay last
 *    year, and takes the feriefratrekk for the holiday weeks from June's salary.
 *  - A job that ends pays all holiday pay it still owes, last year's and this
 *    year's so far, at exit: "Opphører arbeidsforholdet, skal alle opptjente
 *    feriepenger utbetales siste vanlige lønningsdag før fratreden" (ferieloven
 *    § 11 (3), https://lovdata.no/lov/1988-04-29-21/§11). A job that ends after
 *    June paid last year's part in June and pays this year's part at exit.
 *  - So after a job change the new employer pays little or nothing in its first
 *    June, but still deducts the holiday weeks. Arbeidstilsynet: the holiday pay
 *    from the old employer is what covers the pay you lose on holiday at the new
 *    one (https://www.arbeidstilsynet.no/arbeidsforhold/ferie/feriepenger/).
 *
 * Holiday pay is taxable income in the year it is paid (skatteloven § 14-3,
 * https://lovdata.no/lov/1999-03-26-14/§14-3), so an exit payout counts in the
 * exit year, not the year after.
 *
 * `jobsFor(monthKey)` lists each job's gross annual pay that month. Without any
 * pay last year (no history entered), a job that ends this year is taken to
 * have paid its own January rate last year, and the jobs that go on to have
 * paid this June's salary, split by their January rates (else by June). So one
 * ongoing job gives the same result as before the split, and an old job never
 * gets the new job's salary. A job that started this year after another ended
 * gets none.
 *
 * `extraPay` is what an employer paid outside the salary and that gives holiday
 * pay (`jobExtraPay`). The basis is all pay for work (arbeidsvederlag) paid in
 * the year (§ 10 (1)), so:
 *  - Overtime is in it (Virke lists overtidstillegg, bonus and provisjon,
 *    https://www.virke.no/arbeidsgiverstotte/ferie/feriepenger/).
 *  - Commission and bonus are in it when they come from the employee's own work:
 *    "Det skal beregnes feriepenger av bonus og provisjonsbasert lønn" that "er
 *    et resultat av personlig arbeidsinnsats" (Arbeidstilsynet,
 *    https://www.arbeidstilsynet.no/arbeidsforhold/ferie/feriepenger/).
 *  - A share of the net profit («andel av nettoutbytte», § 10 (1) b) and fixed
 *    pay that is earned whether or not you take holiday (c) are not. The app
 *    cannot tell these apart, so the user can choose per bonus row.
 * It earns holiday pay like salary, but takes no part in the feriefratrekk,
 * which comes off the fixed monthly pay. Paid after the job ended, its holiday
 * pay is paid with it. All zeros for a non-positive sats.
 */
export function holidayPayYear(year: number, jobsFor: (monthKey: string) => JobGross[], satsPct: number, extraPay: readonly JobExtraPay[] = []): HolidayPayYear {
  const none: HolidayPayYear = { surplus: 0, junePay: 0, juneDeduction: 0, exitPayouts: [], exitTotal: 0, deductionGap: 0, jobChange: false };
  if (!Number.isFinite(satsPct) || satsPct <= 0) return none;
  const sats = Math.min(100, satsPct) / 100;
  const weeks = satsPct >= 14.3 ? 6 : satsPct >= 12 ? 5 : 25 / 6;
  const safe = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  const key = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

  // Per job: pay earned last year and this year, and the June and January rates.
  const acc = new Map<string, { prev: number; cur: number; june: number; jan: number; first: string; endDate: string | null }>();
  for (const y of [year - 1, year]) {
    for (let m = 1; m <= 12; m++) {
      for (const j of jobsFor(key(y, m))) {
        const a = acc.get(j.jobId) ?? { prev: 0, cur: 0, june: 0, jan: 0, first: '', endDate: j.endDate ?? null };
        const g = safe(j.gross);
        if (g > 0 && !a.first) a.first = key(y, m);
        if (y < year) a.prev += g / 12;
        else {
          a.cur += g / 12;
          if (m === 6) a.june = g;
          if (m === 1) a.jan = g;
        }
        acc.set(j.jobId, a);
      }
    }
  }
  const all = [...acc.values()];

  // No pay entered for last year: assume it equalled this June's salary.
  const endsThisYear = (endDate: string | null): endDate is string => endDate != null && endDate.startsWith(`${year}-`);
  if (all.every(a => a.prev === 0)) {
    const ongoing = all.filter(a => !endsThisYear(a.endDate));
    const juneOngoing = ongoing.reduce((s, a) => s + a.june, 0);
    const janOngoing = ongoing.reduce((s, a) => s + a.jan, 0);
    const replaced = all.some(a => endsThisYear(a.endDate) && a.jan > 0);
    for (const a of all) {
      a.prev = endsThisYear(a.endDate) ? a.jan
        : janOngoing > 0 ? juneOngoing * (a.jan / janOngoing)
        : replaced ? 0 : a.june;
    }
  }
  // A job change: another job started after this one and still pays this year
  // after it. Quitting a side job while the main job goes on is not one.
  const succeeded = (a: (typeof all)[number]) =>
    all.some(o => o !== a && o.cur > 0 && o.first > a.first && !(o.endDate && a.endDate && o.endDate <= a.endDate));

  const june = key(year, 6);
  let junePay = 0;
  let juneDeduction = 0;
  let jobChange = false;
  const exitPayouts: HolidayExitPayout[] = [];
  for (const [jobId, a] of acc) {
    const end = a.endDate;
    if (end && end < key(year, 1)) {
      // Ended last year: it paid all its holiday pay at exit then.
      if (a.prev > 0 && succeeded(a)) jobChange = true;
      continue;
    }
    juneDeduction += (a.june * weeks) / 52;
    if (endsThisYear(end)) {
      // Ends this year: a job still there after June paid last year's part in June.
      const paidInJune = end > june && a.june > 0;
      if (paidInJune) junePay += a.prev * sats;
      const lastYearPart = paidInJune ? 0 : a.prev * sats;
      const thisYearPart = a.cur * sats;
      const amount = lastYearPart + thisYearPart;
      if (amount > 0) exitPayouts.push({ jobId, month: end, amount, lastYearPart, thisYearPart });
      if (succeeded(a)) jobChange = true;
    } else {
      junePay += a.prev * sats;
    }
  }
  const atExit = (jobId: string, month: string, part: 'lastYearPart' | 'thisYearPart', kr: number) => {
    let p = exitPayouts.find(x => x.jobId === jobId && x.month === month);
    if (!p) exitPayouts.push(p = { jobId, month, amount: 0, lastYearPart: 0, thisYearPart: 0 });
    p[part] += kr;
    p.amount += kr;
  };
  for (const c of extraPay) {
    const kr = safe(c.amount) * sats;
    const end = c.endDate ?? null;
    const paidThisYear = c.month.startsWith(`${year}-`);
    if (!(kr > 0) || (!paidThisYear && !c.month.startsWith(`${year - 1}-`))) continue;
    if (end && end < c.month) {
      // Paid after the job ended: its holiday pay came with it.
      if (paidThisYear) atExit(c.jobId, c.month, 'thisYearPart', kr);
    } else if (paidThisYear) {
      // Paid out next June, or at exit when the job ends this year.
      if (endsThisYear(end)) atExit(c.jobId, end, 'thisYearPart', kr);
    } else if (!end || end > june) junePay += kr;
    else if (endsThisYear(end)) atExit(c.jobId, end, 'lastYearPart', kr);
  }
  exitPayouts.sort((x, y) => x.month.localeCompare(y.month));
  const exitTotal = exitPayouts.reduce((s, p) => s + p.amount, 0);
  return {
    surplus: junePay + exitTotal - juneDeduction,
    junePay,
    juneDeduction,
    exitPayouts,
    exitTotal,
    deductionGap: Math.max(0, juneDeduction - junePay),
    jobChange,
  };
}
