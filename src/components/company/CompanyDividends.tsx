import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowRight, Coins, GitCompareArrows, Workflow } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { ME_ID, updateCompany, type CompaniesState } from '../../lib/company/companies';
import { dividendPlan, type DividendStep } from '../../lib/company/companyDividends';
import { corporateTaxPct, personalDividendTaxPct } from '../../lib/norwegianCalendar';
import { currentMonthKey } from '../../lib/date';
import { intlLocale } from '../../i18n/locale';
import { Card } from '../ui/Card';
import { SectionLabel } from '../ui/SectionLabel';
import { SummaryTile } from '../ui/SummaryTile';
import { SegmentedControl } from '../ui/SegmentedControl';
import { NumberRow } from '../ui/NumberRow';
import { MonthPicker } from '../ui/MonthPicker';
import { Badge, Row } from './companyPieces';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The dividend's month: a draft while typing, stored when it is a whole month (or cleared). */
function DividendMonth({ id, value, onCommit }: { id: string; value: string; onCommit: (v: string | undefined) => void }) {
  const [draft, setDraft] = useState(value);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(value); }, [value]);
  return (
    <MonthPicker
      id={id}
      value={draft}
      onChange={(v) => {
        setDraft(v);
        if (v === '') onCommit(undefined);
        else if (MONTH.test(v)) onCommit(v);
      }}
    />
  );
}

/** Formue → Selskaper → Utbytte: plan each company's dividend and see where it goes and what it costs in tax. */
export function CompanyDividends({ state, setState, nameOf, inPlan }: {
  state: CompaniesState;
  setState: Dispatch<SetStateAction<CompaniesState>>;
  nameOf: (id: string) => string;
  /** A plan's dividends: they reach neither the budget nor Prognose. */
  inPlan?: boolean;
}) {
  const { t, lang, formatCurrency, formatCurrencyShort } = useFinance();
  const c = t.companiesPage;
  const d = c.dividends;
  const thisYear = Number(currentMonthKey().slice(0, 4));

  // The years with a planned dividend, and this year.
  const years = useMemo(() => {
    const set = new Set<number>([thisYear]);
    for (const co of state.companies) if (co.dividendMonth && (co.dividend ?? 0) > 0) set.add(Number(co.dividendMonth.slice(0, 4)));
    return [...set].sort((a, b) => a - b);
  }, [state, thisYear]);
  const [picked, setPicked] = useState<number | null>(null);
  const firstPlanned = years.find((y) => y >= thisYear && state.companies.some((co) => (co.dividend ?? 0) > 0 && co.dividendMonth?.startsWith(`${y}-`)));
  const year = picked !== null && years.includes(picked) ? picked : firstPlanned ?? thisYear;

  const plan = useMemo(() => dividendPlan(state, year), [state, year]);
  const nowKey = currentMonthKey();
  const defaultMonth = `${year}-06` >= nowKey ? `${year}-06` : nowKey;
  const payers = state.companies.filter((co) => co.form !== 'ENK');
  const ownsDirectly = (id: string) => state.links.some((l) => l.owner === ME_ID && l.company === id);
  const kept = plan.companies.reduce((s, x) => s + Math.max(0, x.kept), 0);
  const pctText = (v: number) => v.toLocaleString(intlLocale(lang), { maximumFractionDigits: 2 });
  const corp = pctText(corporateTaxPct(year));
  const personalPct = pctText(personalDividendTaxPct(year));
  const kr = (v: number) => formatCurrency(Math.round(v));

  const ruleText = (s: DividendStep) =>
    s.rule === 'threePct' ? d.rules.threePct.replace('{corp}', corp)
      : s.rule === 'person' ? d.rules.person.replace('{pct}', personalPct)
        : d.rules[s.rule];

  return (
    <div className="space-y-6 md:space-y-7">
      <Card padding="md">
        <SectionLabel as="h2" icon={<Coins />} className="mb-2">{d.planned}</SectionLabel>
        <p className="text-[13px] mb-4 max-w-3xl" style={{ color: 'var(--text-2)' }}>{inPlan ? d.plannedHintPlan : d.plannedHint}</p>
        {payers.length === 0 ? (
          <p className="text-[14px] py-4" style={{ color: 'var(--text-2)' }}>{d.none}</p>
        ) : (
          <ul>
            {payers.map((co) => {
              const name = co.name || c.newCompany;
              return (
                <li key={co.id} className="py-4 border-t first:border-t-0 first:pt-0" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex flex-wrap items-center gap-1.5 mb-3">
                    <span className="text-[14px] font-medium [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>{name}</span>
                    <Badge>{c.forms[co.form]}</Badge>
                    {co.role !== 'other' && <Badge tone="brass">{c.roles[co.role]}</Badge>}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
                    <NumberRow
                      label={d.amount}
                      value={co.dividend ?? null}
                      suffix="kr"
                      placeholder="0"
                      onCommit={(v) => setState((s) => updateCompany(s, co.id, {
                        dividend: Math.max(0, v),
                        // A first amount needs a month to count in: June of the year
                        // shown, or this month when that June is past.
                        dividendMonth: co.dividendMonth ?? defaultMonth,
                      }))}
                      onBlank={() => setState((s) => updateCompany(s, co.id, { dividend: undefined }))}
                    />
                    <div>
                      <label htmlFor={`dividend-month-${co.id}`} className="block mb-2 text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{d.month}</label>
                      <DividendMonth
                        id={`dividend-month-${co.id}`}
                        value={co.dividendMonth ?? ''}
                        onCommit={(v) => setState((s) => updateCompany(s, co.id, { dividendMonth: v }))}
                      />
                    </div>
                    {ownsDirectly(co.id) && (
                      <div>
                        <NumberRow
                          label={d.shielding}
                          value={co.shielding ?? null}
                          suffix="kr"
                          placeholder="0"
                          onCommit={(v) => setState((s) => updateCompany(s, co.id, { shielding: Math.max(0, v) }))}
                          onBlank={() => setState((s) => updateCompany(s, co.id, { shielding: undefined }))}
                        />
                        <p className="mt-1 text-[11px]" style={{ color: 'var(--text-3)' }}>{d.shieldingHint}</p>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {years.length > 1 && (
        <SegmentedControl<string>
          role="radiogroup"
          ariaLabel={d.yearLabel}
          value={String(year)}
          onChange={(v) => setPicked(Number(v))}
          items={years.map((y) => ({ value: String(y), label: String(y) }))}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 md:gap-4">
        <SummaryTile
          label={`${d.tileToMe} ${year}`}
          value={kr(plan.toMe.net)}
          sub={plan.toMe.gross > 0 ? d.tileToMeSub.replace('{gross}', formatCurrencyShort(plan.toMe.gross)).replace('{tax}', formatCurrencyShort(plan.toMe.tax)) : undefined}
        />
        <SummaryTile label={d.tileTax} value={kr(plan.totalTax)} sub={d.tileTaxSub} />
        <SummaryTile label={d.tileKept} value={kr(kept)} sub={d.tileKeptSub} />
      </div>

      <Card padding="md">
        <SectionLabel as="h2" icon={<Workflow />} className="mb-3">{`${d.flow} ${year}`}</SectionLabel>
        {plan.steps.length === 0 ? (
          <p className="text-[14px] py-2" style={{ color: 'var(--text-2)' }}>{d.flowEmpty.replace('{year}', String(year))}</p>
        ) : (
          <ul>
            {plan.steps.map((s) => (
              <li key={`${s.payer}-${s.receiver}`} className="py-3 border-t first:border-t-0 first:pt-0 flex flex-wrap items-start justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5 text-[14px]" style={{ color: 'var(--text-1)' }}>
                    <span className="[overflow-wrap:anywhere]">{nameOf(s.payer)}</span>
                    <ArrowRight size={14} aria-hidden="true" style={{ color: 'var(--text-3)' }} />
                    <span className="sr-only">{d.to}</span>
                    <span className="font-medium [overflow-wrap:anywhere]">{nameOf(s.receiver)}</span>
                    <span className="text-[12px] font-mono" style={{ color: 'var(--text-3)' }}>{Math.round(s.pct * 10) / 10} %</span>
                  </span>
                  <span className="block text-[12px] mt-0.5" style={{ color: s.rule === 'group' ? 'var(--positive)' : 'var(--text-3)' }}>{ruleText(s)}</span>
                </span>
                <span className="text-right shrink-0">
                  <span className="block font-mono tabular-nums text-[14px]" style={{ color: 'var(--text-1)' }}>{kr(s.amount)}</span>
                  {s.rule !== 'other' && (
                    <span className="block font-mono tabular-nums text-[12px]" style={{ color: s.tax > 0 ? 'var(--negative)' : 'var(--text-3)' }}>{d.taxOn.replace('{v}', kr(s.tax))}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {plan.holding && (
        <Card padding="md">
          <SectionLabel as="h2" icon={<GitCompareArrows />} className="mb-2">{d.compare}</SectionLabel>
          <Row label={d.compareReceived} value={kr(plan.holding.received)} />
          <Row label={d.compareWith} value={kr(plan.holding.taxWith)} />
          <Row label={d.compareWithout} value={kr(plan.holding.taxWithout)} />
          <Row label={d.compareDeferred} value={kr(plan.holding.taxWithout - plan.holding.taxWith)} emphasis />
          <p className="mt-2 text-[12px]" style={{ color: 'var(--text-3)' }}>{d.compareHint}</p>
        </Card>
      )}
    </div>
  );
}
