import { Fragment, useMemo, useState } from 'react';
import { ReceiptText } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { intlLocale } from '../i18n/locale';
import { billingByMonth, billingByYear, type BillingRow } from '../lib/billing';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { SummaryTile } from './ui/SummaryTile';

/**
 * What the client is invoiced against what the job pays, for the months with
 * billed hours. Nothing without any, so the page is unchanged for others.
 */
export function BillingCard() {
  const { t, lang, formatCurrencyShort: money, billedHours, salaries, jobs, bonuses, overtime } = useFinance();
  const months = useMemo(
    () => billingByMonth(billedHours, { salaries, jobs, bonuses, overtime }),
    [billedHours, salaries, jobs, bonuses, overtime],
  );
  const years = useMemo(() => billingByYear(months, bonuses), [months, bonuses]);
  const [picked, setPicked] = useState<number | null>(null);
  if (months.length === 0) return null;

  const yearList = [...new Set(years.map(y => y.year))];
  const year = picked !== null && yearList.includes(picked) ? picked : yearList[0];
  const rows = months.filter(m => m.month.startsWith(`${year}-`));
  const perJob = years.filter(y => y.year === year);
  const sum = (f: (y: (typeof perJob)[number]) => number) => perJob.reduce((s, y) => s + f(y), 0);
  const [hours, invoiced, pay, otherCommission] = [sum(y => y.hours), sum(y => y.invoiced), sum(y => y.pay), sum(y => y.otherCommission)];
  const number = (v: number) => v.toLocaleString(intlLocale(lang), { maximumFractionDigits: 1 });
  const share = (v: number | null) => (v === null ? '—' : `${number(v)} %`);
  const jobName = (id: string) => {
    const j = jobs.find(x => x.id === id);
    return j?.employer || j?.role || t.salaryPage.overlapUnknownJob;
  };
  const showJob = perJob.length > 1;
  const th = 'py-2 px-1 sm:px-2 font-medium uppercase sm:tracking-wider text-[10px]';
  const td = 'py-2 px-1 sm:px-2 font-mono tabular-nums whitespace-nowrap';

  // On a narrow screen the job name gets its own line, so the figures fit.
  const dataRow = (key: string, period: string, r: BillingRow) => (
    <Fragment key={key}>
      {showJob && (
        <tr className="sm:hidden border-t border-[var(--border)]">
          <td colSpan={5} className="pt-2 text-left" style={{ color: 'var(--text-2)' }}>{jobName(r.jobId)}</td>
        </tr>
      )}
      <tr className={`${showJob ? 'sm:border-t' : 'border-t'} border-[var(--border)]`} style={{ color: 'var(--text-1)' }}>
        <td className={`${td} pl-0 text-left font-semibold`}>{period}</td>
        {showJob && <td className="hidden sm:table-cell py-2 px-2 text-left">{jobName(r.jobId)}</td>}
        <td className={`${td} text-right`}>{number(r.hours)}</td>
        <td className={`${td} text-right`}>{money(r.invoiced)}</td>
        <td className={`${td} text-right`}>{money(r.pay)}</td>
        <td className={`${td} pr-0 text-right`}>{share(r.paySharePct)}</td>
      </tr>
    </Fragment>
  );

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-4">
      <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
        <ReceiptText size={14} strokeWidth={2} className="text-[var(--text-2)]" />
        <SectionLabel as="h2">{t.salary.billingTitle}</SectionLabel>
        {yearList.length > 1 && (
          <select
            aria-label={t.salary.billingYear}
            value={year}
            onChange={(e) => setPicked(Number(e.target.value))}
            className="ml-auto h-8 bg-[var(--bg-raised)] border border-[var(--border)] rounded-[6px] px-2 text-[12px] text-[var(--text-1)] focus:outline-none focus:ring-2 focus:ring-[var(--positive)]"
          >
            {yearList.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        )}
      </div>
      <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{t.salary.billingDesc}</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 md:gap-4">
        <SummaryTile
          label={`${t.salary.billedSum} ${year}`}
          value={money(invoiced)}
          sub={hours > 0 ? t.salary.billingAvgRate.replace('{hours}', number(hours)).replace('{rate}', money(invoiced / hours)) : undefined}
        />
        <SummaryTile
          label={`${t.salary.billingPayCol} ${year}`}
          value={money(pay)}
          sub={(otherCommission > 0 ? t.salary.billingMonthsPlus : t.salary.billingMonths)
            .replace('{amount}', money(otherCommission))
            .replace('{count}', String(new Set(rows.map(r => r.month)).size))}
        />
        <SummaryTile label={t.salary.billingShare} value={share(invoiced > 0 ? (pay / invoiced) * 100 : null)} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[11px] sm:text-[12px] border-t border-[var(--border)]">
          <thead>
            <tr style={{ color: 'var(--text-2)' }}>
              <th scope="col" className={`${th} pl-0 text-left`}>{t.salary.billingMonthCol}</th>
              {showJob && <th scope="col" className={`${th} hidden sm:table-cell text-left`}>{t.salary.billingJobCol}</th>}
              <th scope="col" className={`${th} text-right`}>{t.salary.billingHoursCol}</th>
              <th scope="col" className={`${th} text-right`}>{t.salary.billedSum}</th>
              <th scope="col" className={`${th} text-right`}>{t.salary.billingPayCol}</th>
              <th scope="col" className={`${th} pr-0 text-right`}>{t.salary.billingShareCol}</th>
            </tr>
          </thead>
          <tbody>{rows.map(r => dataRow(`${r.month}:${r.jobId}`, r.month, r))}</tbody>
          {showJob && <tfoot className="font-semibold">{perJob.map(y => dataRow(y.jobId, String(year), y))}</tfoot>}
        </table>
      </div>
    </Card>
  );
}
