import { Clock } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import type { HoursIncome } from '../lib/companyHours';
import { intlLocale } from '../i18n/locale';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';

/** Planer: one operating AS's billed hours: the key figures, the year in weeks and the calculation. */
export function CompanyHoursCard({ x, title, planName }: { x: HoursIncome; title: string; planName: string }) {
  const { t, lang, formatCurrency } = useFinance();
  const h = t.companiesPage.plans.hours;
  const kr = (v: number) => formatCurrency(Math.round(v));
  const num = (v: number) => v.toLocaleString(intlLocale(lang), { maximumFractionDigits: 1 });
  const weeks = (v: number) => h.weeks.replace('{n}', num(v));

  // The bar spans the possible weeks, or the weeks entered when they are more.
  const span = Math.max(x.weeksInYear, x.weeks);
  const parts = [
    { key: 'covering', label: h.covering, weeks: x.coveringWeeks, bg: 'color-mix(in srgb, var(--brass) 22%, transparent)', fg: 'var(--brass)' },
    { key: 'profit', label: h.profit, weeks: x.profitWeeks, bg: 'color-mix(in srgb, var(--forest-light) 28%, transparent)', fg: 'var(--forest-light)' },
    { key: 'idle', label: h.idle, weeks: x.idleWeeks, bg: 'var(--surface-3)', fg: 'var(--text-3)' },
  ];
  const short = x.breakEvenWeeks !== null && x.breakEvenWeeks > x.weeks;

  const tiles = [
    { label: h.revenue, value: kr(x.revenue), sub: h.revenueSub.replace('{hours}', num(x.hours)).replace('{rate}', kr(x.rate)) },
    { label: h.salaryNet, value: kr(x.salaryNet), sub: (x.salaryFromSalaryPage ? h.salaryNetSubPage : h.salaryNetSub).replace('{gross}', kr(x.salary)) },
    { label: h.payable, value: kr(Math.max(0, x.resultAfterTax)), sub: h.payableSub.replace('{pct}', num(x.corporateTaxPct)), good: x.resultAfterTax > 0 },
  ];
  const rows: { label: string; value: string; strong?: boolean; minus?: boolean }[] = [
    { label: h.rowHours.replace('{weeks}', num(x.weeks)).replace('{perWeek}', num(x.hoursPerWeek)), value: h.hoursOf.replace(`{n}`, num(x.hours)) },
    { label: h.rowRevenue, value: kr(x.revenue) },
    { label: h.rowSalary, value: `−${kr(x.salary)}`, minus: true },
    { label: h.rowExtras.replace('{pct}', num(x.pensionPct)), value: `−${kr(x.salaryExtras)}`, minus: true },
    { label: h.rowRunning, value: `−${kr(x.runningCost)}`, minus: true },
    { label: h.rowBefore, value: kr(x.resultBeforeTax), strong: true },
    { label: h.rowTax.replace('{pct}', num(x.corporateTaxPct)), value: `−${kr(x.corporateTax)}`, minus: true },
    { label: h.rowAfter, value: kr(x.resultAfterTax), strong: true },
  ];

  return (
    <Card padding="md">
      <SectionLabel icon={<Clock />} className="mb-3">{title}</SectionLabel>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-[8px] border px-4 py-3" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{tile.label}</div>
            <div className="mt-1.5 font-mono tabular-nums text-[20px] font-semibold" style={{ color: tile.good ? 'var(--forest-light)' : 'var(--text-1)' }}>{tile.value}</div>
            <div className="mt-1 font-mono text-[11.5px]" style={{ color: 'var(--text-3)' }}>{tile.sub}</div>
          </div>
        ))}
      </div>

      <SectionLabel className="mb-2">{h.yearInWeeks.replace('{weeks}', num(x.weeksInYear))}</SectionLabel>
      <div className="flex h-8 rounded-[6px] overflow-hidden border text-[12px]" style={{ borderColor: 'var(--border)' }} aria-hidden="true">
        {parts.filter((p) => p.weeks > 0).map((p) => (
          <div key={p.key} className="flex items-center px-2 whitespace-nowrap overflow-hidden" style={{ width: `${(p.weeks / span) * 100}%`, background: p.bg, color: p.fg }}>
            {weeks(p.weeks)}
          </div>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 mt-2.5 mb-5 text-[12.5px]" style={{ color: 'var(--text-2)' }}>
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-[2px]" style={{ background: p.fg }} />
            {p.label}: <span className="font-mono font-semibold" style={{ color: 'var(--text-1)' }}>{weeks(p.weeks)}</span>
            {p.key === 'covering' && x.breakEvenHours !== null && !short && <span>({h.hoursOf.replace('{n}', num(x.breakEvenHours))})</span>}
          </li>
        ))}
      </ul>
      {short && x.breakEvenWeeks !== null && (
        <p className="-mt-3 mb-4 text-[12.5px]" style={{ color: 'var(--warning)' }}>{h.short.replace('{weeks}', num(x.breakEvenWeeks))}</p>
      )}

      <dl className="grid grid-cols-[1fr_auto] text-[13px]">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="py-1.5 border-t" style={{ borderColor: 'var(--border)', color: r.strong ? 'var(--text-1)' : 'var(--text-2)', fontWeight: r.strong ? 600 : 400 }}>{r.label}</dt>
            <dd className="py-1.5 border-t text-right font-mono tabular-nums" style={{ borderColor: 'var(--border)', color: r.minus ? 'var(--negative)' : 'var(--text-1)', fontWeight: r.strong ? 600 : 400 }}>{r.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{h.note.replace('{plan}', planName)}</p>
    </Card>
  );
}
