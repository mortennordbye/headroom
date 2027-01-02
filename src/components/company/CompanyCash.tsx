import { Fragment, useId, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useFinance } from '../../context/FinanceContext';
import { onCommission, type CompanyModel, type CompanyResult } from '../../lib/company/companyCost';
import { cashDueDates, cashFieldsOf, openingOfOtherYear, type CashMonth, type CompanyCashYear } from '../../lib/company/companyCash';
import { CASH_DEFAULTS, clampCashField, type CompanyCashFields } from '../../lib/company/companyCashFields';
import { hireInUse } from '../../lib/company/companyHire';
import { Gives, GivesNum } from './CompanyBlocks';
import { CashBalanceChart } from './CompanyModelCharts';
import { MonthField } from './CompanyMonthField';
import { CompanyScenarioStrip } from './CompanyScenarioStrip';
import { blockNo, fill } from './companyBlockNav';
import { useCompanyFormat } from './companyFormat';
import { Row, Stat } from './companyPieces';
import { NumberRow } from '../ui/NumberRow';
import { SectionLabel } from '../ui/SectionLabel';

const COL = 'text-right shrink-0 w-[84px] sm:w-[104px]';
/** In and out are for wide screens; a phone has the change and the balance. */
const WIDE_COL = `${COL} hidden md:block`;
const NUM = 'font-mono tabular-nums';

/** Block 10: when the money of the year comes and goes, and the lowest balance (companyCash). */
export function CompanyCash({ model, setModel, cash, baseline, year, result }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  cash: CompanyCashYear;
  /** The same year without the levers, the client loss and the new hire; null when there are none. */
  baseline: CompanyCashYear | null;
  year: number;
  result: CompanyResult;
}) {
  const { t } = useFinance();
  const c = t.companyModel.cash;
  const { locale, nf, kr, short, amount, month, signed } = useCompanyFormat();
  const uid = useId();
  const fields = cashFieldsOf(model, year);
  const oldOpening = openingOfOtherYear(model, year);
  const opening = oldOpening ? null : model.cash?.opening ?? null;
  const due = useMemo(() => cashDueDates(year), [year]);
  // The lowest month is open until the user opens or folds one.
  const [picked, setPicked] = useState<number | null | undefined>(undefined);
  const open = picked === undefined ? cash.lowest.month : picked;

  const set = (key: Exclude<keyof CompanyCashFields, 'opening'>) => (v: number) => setModel((m) => ({ ...m, cash: { ...m.cash, [key]: clampCashField(key, v) } }));
  // The amount is stored with the year whose 1 January it is for.
  const setOpening = (v: number) => setModel((m) => ({ ...m, cash: { ...m.cash, opening: clampCashField('opening', v), openingYear: year } }));
  const clearOpening = () => setModel((m) => { const { opening: _opening, openingYear: _year, ...rest } = m.cash ?? {}; return { ...m, cash: rest }; });

  const plain = (v: number) => `${v < 0 ? '−' : ''}${nf(Math.abs(v))}`;
  const list = (names: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const shortDay = (iso: string) => day(iso).replace(/\p{L}{4,}/u, (name) => name.slice(0, 3));
  /** The due date in month m, with its place among the year's dates. */
  const dueIn = (dates: string[], m: number) => { const k = dates.findIndex((d) => Number(d.slice(5, 7)) === m); return k < 0 ? null : { k, date: day(dates[k]) }; };
  const monthsText = (n: number) => { const v = short(n); return v === '1' ? c.oneMonth : c.months.replace('{n}', v); };
  const back = (m: number, n: number) => month(((m - 1 - n) % 12 + 12) % 12 + 1);

  const lag = Math.floor(fields.payDays / 30);
  const split = fields.payDays % 30 > 0;
  const invoicedIn = (m: number) => list([...(split ? [back(m, lag + 1)] : []), back(m, lag)]);
  // The month that gets July's few invoices, when that is what makes it low.
  const mean = cash.months.reduce((s, m) => s + m.received, 0) / 12;
  const lowIn = cash.months.reduce((a, b) => (b.received < a.received ? b : a));
  const afterJuly = !split && lowIn.month === (6 + lag) % 12 + 1 && lowIn.received < mean * 0.6 ? lowIn.month : null;
  const commission = model.groups.some((g) => onCommission(g) && g.count > 0);

  const events = (m: CashMonth) => [
    m.vat !== 0 && (m.vat < 0 ? c.ev.vatBack : c.ev.vat),
    m.employerTax > 0 && c.ev.employerTax,
    m.holiday > 0 && c.ev.holiday,
    m.bonus > 0 && c.ev.bonus,
    m.tax > 0 && c.ev.tax,
    m.dividend > 0 && c.ev.dividend,
    m.month === afterJuly && (lag === 0 ? c.ev.lowInJuly : c.ev.low),
  ].filter(Boolean).join(' · ');

  /** "mai og juni · frist 31. august": the two months before the term's date. */
  const term = (dates: string[], m: number) => {
    const d = dueIn(dates, m);
    return d ? c.term.replace('{a}', back(1, 2 - 2 * d.k)).replace('{b}', back(1, 1 - 2 * d.k)).replace('{date}', d.date) : undefined;
  };
  const details = (m: CashMonth): Array<{ label: string; sub?: string; value: number }> => [
    { label: c.received, sub: c.receivedSub.replace('{months}', invoicedIn(m.month)), value: m.received },
    { label: c.leaveRefund, sub: c.leaveRefundSub, value: m.leaveRefund },
    { label: c.salary, sub: commission ? c.salarySubCommission.replace('{month}', back(m.month, 1)) : c.salarySub, value: -m.salary },
    { label: c.holiday, sub: c.lastYear, value: -m.holiday },
    { label: c.bonus, sub: c.lastYear, value: -m.bonus },
    { label: c.employerTax, sub: term(due.employerTax, m.month), value: -m.employerTax },
    { label: c.vat, sub: term(due.vat, m.month), value: -m.vat },
    { label: c.otherCosts, sub: c.withVat, value: -m.otherCosts },
    { label: c.subcontractors, sub: c.withVat, value: -m.subcontractors },
    { label: c.interest, value: -m.interest },
    { label: c.tax, sub: c.taxSub.replace('{date}', dueIn(due.corporateTax, m.month)?.date ?? ''), value: -m.tax },
    { label: c.dividend, sub: c.lastYear, value: -m.dividend },
  ].filter((row, i) => i === 0 || row.value !== 0);

  const low = cash.lowest.balance;
  const num = (v: string): ReactNode => <GivesNum>{v}</GivesNum>;
  const outcome = low < 0 ? (result.ebit > 0 ? c.givesBelow : c.givesLoss) : cash.missing > 0 ? c.givesShort : c.givesHolds;

  return (
    <div data-testid="company-cash">
      <p className="mb-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.intro}</p>
      <CompanyScenarioStrip model={model} year={year} />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <NumberRow label={c.opening.replace('{year}', String(year))} suffix="kr" value={opening} placeholder="0" onCommit={setOpening} onBlank={clearOpening} />
        <div>
          <NumberRow label={c.payDays} suffix={c.unitDays} value={fields.payDays} onCommit={set('payDays')} />
          {fields.payDays !== CASH_DEFAULTS.payDays && <p className="mt-2 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.payDaysNote}</p>}
        </div>
        <NumberRow label={c.buffer} suffix={c.unitBuffer} value={fields.bufferMonths} onCommit={set('bufferMonths')} />
        <MonthField label={c.holidayMonth} value={fields.holidayMonth} onChange={set('holidayMonth')} />
        <MonthField label={c.bonusMonth} value={fields.bonusMonth} onChange={set('bonusMonth')} />
        <MonthField label={c.dividendMonth} value={fields.dividendMonth} onChange={set('dividendMonth')} />
      </div>
      {opening == null && (
        <p className="mt-3 text-[11.5px]" style={{ color: 'var(--brass)' }}>
          {oldOpening && `${c.oldOpening.replace('{amount}', kr(oldOpening.opening)).replace('{year}', String(oldOpening.year))} `}
          {c.noOpening.replace('{year}', String(year))}
        </p>
      )}
      <p className="mt-3 mb-5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.estimates}</p>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat
          label={c.lowest} value={kr(low)} sub={c.lowestSub.replace('{month}', month(cash.lowest.month))}
          color={low < 0 ? 'var(--negative)' : cash.missing > 0 ? 'var(--brass)' : 'var(--positive)'}
        />
        <Stat
          label={c.bufferThen}
          value={low < 0 ? c.bufferEmpty : cash.lowestInMonths == null ? '–' : monthsText(cash.lowestInMonths)}
          sub={c.bufferSub.replace('{months}', monthsText(fields.bufferMonths)).replace('{goal}', amount(cash.goal).replace(/ /g, '\u00a0'))}
        />
        <Stat label={c.owedMost} value={kr(cash.owedMost.amount)} sub={c.owedMostSub.replace('{month}', month(cash.owedMost.month))} />
        <Stat
          label={c.yearChange} value={signed(cash.change, kr)} color={cash.change < 0 ? 'var(--negative)' : 'var(--positive)'}
          sub={baseline ? c.yearScenario : (result.depreciation > 0 ? c.yearKeptDep : c.yearKept).replace('{n}', String(blockNo('result')))}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <SectionLabel>{c.chart}</SectionLabel>
        <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: 'var(--text-2)' }}>
          <Legend color="var(--forest)">{c.balance}</Legend>
          {cash.belowZero.length > 0 && <Legend color="var(--rust)">{c.belowZero}</Legend>}
          {baseline && <Legend color="var(--text-2)" line>{t.companyModel.curveBaseline}</Legend>}
          {cash.goal > 0 && <Legend color="var(--brass)" line>{c.buffer}</Legend>}
        </div>
      </div>
      <CashBalanceChart cash={cash} baseline={baseline} />
      {baseline && (
        <Gives>
          {fill(outcome, {
            ebit: num(signed(result.ebit, amount)), missing: num(amount(cash.missing)), months: list(cash.belowZero.map((m) => month(m))),
          })}
        </Gives>
      )}

      <div className="mt-5 flex items-center justify-between gap-3">
        <SectionLabel>{c.list}</SectionLabel>
        <span aria-hidden className="flex gap-3 text-[10px] font-medium uppercase tracking-[0.1em]" style={{ color: 'var(--text-3)' }}>
          <span className={WIDE_COL}>{c.colIn}</span>
          <span className={WIDE_COL}>{c.colOut}</span>
          <span className={COL}>{c.colChange}</span>
          <span className={COL}>{c.balance}</span>
        </span>
      </div>
      <div className="mt-1" data-testid="cash-months">
        {cash.months.map((m) => {
          const on = open === m.month;
          return (
            <Fragment key={m.month}>
              <button
                type="button"
                aria-expanded={on}
                aria-controls={`${uid}-${m.month}`}
                onClick={() => setPicked(on ? null : m.month)}
                className="w-full flex items-center justify-between gap-3 py-2 border-t first:border-t-0 text-left"
                style={{ borderColor: 'var(--border)' }}
              >
                <span className="flex-1 min-w-0 md:flex md:items-baseline md:gap-3.5">
                  <span className={`block md:min-w-[84px] text-[13px] first-letter:uppercase ${on ? 'font-semibold' : ''}`} style={{ color: 'var(--text-1)' }}>{month(m.month)}</span>
                  <span className="block text-[11px]" style={{ color: 'var(--text-3)' }}>{events(m)}</span>
                </span>
                <span className={`${WIDE_COL} ${NUM} text-[12px]`} style={{ color: 'var(--text-2)' }}><span className="sr-only">{c.colIn} </span>{plain(m.in)}</span>
                <span className={`${WIDE_COL} ${NUM} text-[12px]`} style={{ color: 'var(--text-2)' }}><span className="sr-only">{c.colOut} </span>{plain(-m.out)}</span>
                <span className={`${COL} ${NUM} text-[12px]`} style={{ color: m.change < 0 ? 'var(--negative)' : 'var(--positive)' }}><span className="sr-only">{c.colChange} </span>{signed(m.change, plain)}</span>
                <span className={`${COL} ${NUM} text-[13px]`} style={{ color: m.balance < 0 ? 'var(--negative)' : 'var(--text-1)' }}><span className="sr-only">{c.balance} </span>{plain(m.balance)}</span>
              </button>
              <div id={`${uid}-${m.month}`} hidden={!on} className="mb-2 rounded-[8px] px-3.5 py-2" style={{ background: 'var(--surface-2)' }}>
                {on && (
                  <>
                    {details(m).map((row) => <Row key={row.label} label={row.label} sub={row.sub} value={kr(row.value)} />)}
                    <Row
                      label={c.changeIn.replace('{month}', month(m.month))} emphasis
                      value={<span style={{ color: m.change < 0 ? 'var(--negative)' : 'var(--positive)' }}>{kr(m.change)}</span>}
                    />
                    <Row label={c.owed} sub={c.owedSub} value={kr(m.owed)} />
                  </>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className="mt-5">
        <SectionLabel>{c.due.replace('{year}', String(year))}</SectionLabel>
        <dl className="mt-1">
          {[
            [c.dueWithheld, c.dueWithheldText],
            [c.vat, due.vat.map(shortDay).join(' · ')],
            [c.employerTax, due.employerTax.map(shortDay).join(' · ')],
            [c.dueTax, due.corporateTax.map(shortDay).join(' · ')],
          ].map(([label, text]) => (
            <div key={label} className="py-2 border-t first:border-t-0 md:flex md:gap-4" style={{ borderColor: 'var(--border)' }}>
              <dt className="text-[13px] md:w-[200px] md:shrink-0" style={{ color: 'var(--text-2)' }}>{label}</dt>
              <dd className="text-[12px] font-mono" style={{ color: 'var(--text-1)' }}>{text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.simplified}{hireInUse(model.hire, model.groups, year) && ` ${t.companyModel.hire.cashNote}`}</p>
      </div>
    </div>
  );
}

function Legend({ color, line, children }: { color: string; line?: boolean; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={line ? 'w-3.5 border-t border-dashed' : 'w-2 h-2 rounded-[2px]'} style={line ? { borderColor: color } : { background: color }} />
      {children}
    </span>
  );
}
