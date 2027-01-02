import { Clock } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { DEFAULT_HOURS_PER_WEEK, DEFAULT_OWNER_PENSION_PCT, type HoursIncome } from '../../lib/company/companyHours';
import type { Company, CompanyHours } from '../../lib/company/companies';
import { intlLocale } from '../../i18n/locale';
import { Card } from '../ui/Card';
import { NumberRow } from '../ui/NumberRow';
import { SectionLabel } from '../ui/SectionLabel';
import { SliderRow } from '../ui/SliderRow';

const RATE_MIN = 500;
const RATE_MAX = 2500;
const RATE_STEP = 50;

/**
 * Planer: one operating AS's billed hours as a tool. The inputs on the left,
 * the result on the right: a finding, the key figures, the year in weeks and
 * the calculation (folded).
 */
export function CompanyHoursCard({ company, x, weeksInYear, usesSalaryPage, onHours, onYearlyCost }: {
  company: Company;
  /** The figures, or null while the company has no rate and no weeks. */
  x: HoursIncome | null;
  weeksInYear: number;
  /** A blank salary here is the salary page's gross (only one company has that). */
  usesSalaryPage: boolean;
  onHours: (k: keyof CompanyHours, v: number | undefined) => void;
  onYearlyCost: (v: number | undefined) => void;
}) {
  const { t, lang, formatCurrencyShort, grossAnnualIncome } = useFinance();
  const c = t.companiesPage;
  const h = c.plans.hours;
  const kr = (v: number) => formatCurrencyShort(Math.round(v));
  const num = (v: number) => v.toLocaleString(intlLocale(lang), { maximumFractionDigits: 1 });
  const hours = company.hours ?? {};
  const weeksMax = Math.max(Math.ceil(weeksInYear), hours.weeks ?? 0);

  return (
    <Card padding="md">
      <SectionLabel as="h2" icon={<Clock />} className="mb-4">{h.title.replace('{company}', company.name || c.newCompany)}</SectionLabel>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)] gap-6 lg:gap-7">
        <div className="space-y-4 lg:pr-7 lg:border-r" style={{ borderColor: 'var(--border)' }}>
          <SliderRow label={c.hoursRate} suffix={c.hoursRateSuffix} value={hours.rate ?? 0}
            min={RATE_MIN} max={RATE_MAX} step={RATE_STEP} onChange={(v) => onHours('rate', v)} />
          <SliderRow label={c.hoursWeeks} suffix={h.weeksOf.replace('{n}', num(weeksInYear))} value={hours.weeks ?? 0}
            min={0} max={weeksMax} step={1} onChange={(v) => onHours('weeks', v)} />
          <div className="grid grid-cols-2 gap-3">
            <NumberRow label={c.hoursPerWeek} value={hours.hoursPerWeek ?? null} placeholder={num(DEFAULT_HOURS_PER_WEEK)}
              onCommit={(v) => onHours('hoursPerWeek', Math.max(0, v))} onBlank={() => onHours('hoursPerWeek', undefined)} />
            <NumberRow label={c.hoursPension} suffix="%" value={hours.pensionPct ?? null} placeholder={String(DEFAULT_OWNER_PENSION_PCT)}
              onCommit={(v) => onHours('pensionPct', Math.max(0, v))} onBlank={() => onHours('pensionPct', undefined)} />
          </div>
          <div>
            <NumberRow label={c.hoursSalary} suffix={c.hoursSalarySuffix} value={hours.salary ?? null}
              placeholder={String(usesSalaryPage ? Math.round(grossAnnualIncome) : 0)}
              onCommit={(v) => onHours('salary', Math.max(0, v))} onBlank={() => onHours('salary', undefined)} />
            <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>{usesSalaryPage ? c.hoursSalaryHint : c.hoursSalaryHintOther}</p>
          </div>
          <div>
            <NumberRow label={c.yearlyCost} suffix="kr" value={company.yearlyCost ?? null} placeholder={c.yearlyCostPlaceholder}
              onCommit={(v) => onYearlyCost(Math.max(0, v))} onBlank={() => onYearlyCost(undefined)} />
          </div>
        </div>

        {x ? <Result x={x} kr={kr} num={num} /> : (
          <p className="self-center text-[14px]" style={{ color: 'var(--text-2)' }}>{h.empty}</p>
        )}
      </div>
      <p className="mt-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{h.note}</p>
    </Card>
  );
}

function Result({ x, kr, num }: { x: HoursIncome; kr: (v: number) => string; num: (v: number) => string }) {
  const { t } = useFinance();
  const h = t.companiesPage.plans.hours;
  const weeks = (v: number) => h.weeks.replace('{n}', num(v));

  // The finding: how many weeks pay the salary and costs, and how many the year has to spare.
  const need = x.breakEvenWeeks;
  const spare = need === null ? null : x.weeksInYear - need;
  const template = need === null || spare === null ? null : spare < 0 ? h.findingTooMany : x.salaryFromSalaryPage ? h.findingToday : h.finding;
  const values: Record<string, string> = { '{need}': weeks(need ?? 0), '{spare}': weeks(Math.max(0, spare ?? 0)), '{year}': weeks(x.weeksInYear) };
  const parts = template?.split(/(\{need\}|\{spare\}|\{year\})/) ?? [];

  const span = Math.max(x.weeksInYear, x.weeks);
  const bars = [
    { key: 'covering', label: h.covering, weeks: x.coveringWeeks, bg: 'color-mix(in srgb, var(--brass) 22%, transparent)', fg: 'var(--brass)' },
    { key: 'profit', label: h.profit, weeks: x.profitWeeks, bg: 'color-mix(in srgb, var(--forest-light) 28%, transparent)', fg: 'var(--forest-light)' },
    { key: 'idle', label: h.idle, weeks: x.idleWeeks, bg: 'var(--surface-3)', fg: 'var(--text-3)' },
  ];
  const tiles = [
    { label: h.revenue, value: kr(x.revenue), sub: h.revenueSub.replace('{hours}', num(x.hours)).replace('{rate}', kr(x.rate)) },
    { label: h.salaryNet, value: kr(x.salaryNet), sub: h.salaryNetSub.replace('{gross}', kr(x.salary)) },
    { label: h.payable, value: kr(Math.max(0, x.resultAfterTax)), sub: h.payableSub.replace('{pct}', num(x.corporateTaxPct)), good: x.resultAfterTax > 0 },
  ];
  const rows: { label: string; value: string; strong?: boolean; minus?: boolean }[] = [
    { label: h.rowHours.replace('{weeks}', num(x.weeks)).replace('{perWeek}', num(x.hoursPerWeek)), value: h.hoursOf.replace('{n}', num(x.hours)) },
    { label: h.rowRevenue, value: kr(x.revenue) },
    { label: h.rowSalary, value: `−${kr(x.salary)}`, minus: true },
    { label: h.rowExtras.replace('{pct}', num(x.pensionPct)), value: `−${kr(x.salaryExtras)}`, minus: true },
    { label: h.rowRunning, value: `−${kr(x.runningCost)}`, minus: true },
    { label: h.rowBefore, value: kr(x.resultBeforeTax), strong: true },
    { label: h.rowTax.replace('{pct}', num(x.corporateTaxPct)), value: `−${kr(x.corporateTax)}`, minus: true },
    { label: h.rowAfter, value: kr(x.resultAfterTax), strong: true },
  ];

  return (
    <div className="min-w-0">
      {template && (
        <p className="mb-4 font-serif text-[clamp(22px,2.4vw,28px)] leading-[1.2]" style={{ color: 'var(--text-1)' }}>
          {parts.map((part, i) => (values[part] !== undefined
            ? <em key={i} className="italic" style={{ color: spare !== null && spare < 0 ? 'var(--negative)' : 'var(--brass)' }}>{values[part]}</em>
            : <span key={i}>{part}</span>))}
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-5">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-[8px] border px-3.5 py-3" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{tile.label}</div>
            <div className="mt-1.5 font-mono tabular-nums text-[19px] font-semibold" style={{ color: tile.good ? 'var(--forest-light)' : 'var(--text-1)' }}>{tile.value}</div>
            <div className="mt-1 font-mono text-[11.5px]" style={{ color: 'var(--text-3)' }}>{tile.sub}</div>
          </div>
        ))}
      </div>

      <SectionLabel className="mb-2">{h.yearInWeeks.replace('{weeks}', num(x.weeksInYear))}</SectionLabel>
      <div className="flex h-[30px] rounded-[6px] overflow-hidden border text-[12px]" style={{ borderColor: 'var(--border)' }} aria-hidden="true">
        {bars.filter((b) => b.weeks > 0).map((b) => (
          <div key={b.key} className="flex items-center px-2 whitespace-nowrap overflow-hidden" style={{ width: `${(b.weeks / span) * 100}%`, background: b.bg, color: b.fg }}>
            {num(b.weeks)}
          </div>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 mt-2.5 mb-4 text-[12.5px]" style={{ color: 'var(--text-2)' }}>
        {bars.map((b) => (
          <li key={b.key} className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-[2px]" style={{ background: b.fg }} />
            {b.label} <span className="font-mono font-semibold" style={{ color: 'var(--text-1)' }}>{weeks(b.weeks)}</span>
          </li>
        ))}
      </ul>

      <details className="border-t pt-2.5" style={{ borderColor: 'var(--border)' }}>
        <summary className="cursor-pointer text-[13px]" style={{ color: 'var(--text-2)' }}>{h.showCalc}</summary>
        <dl className="grid grid-cols-[1fr_auto] text-[13px] mt-2">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="py-1.5 border-t" style={{ borderColor: 'var(--border)', color: r.strong ? 'var(--text-1)' : 'var(--text-2)', fontWeight: r.strong ? 600 : 400 }}>{r.label}</dt>
              <dd className="py-1.5 border-t text-right font-mono tabular-nums" style={{ borderColor: 'var(--border)', color: r.minus ? 'var(--negative)' : 'var(--text-1)', fontWeight: r.strong ? 600 : 400 }}>{r.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
