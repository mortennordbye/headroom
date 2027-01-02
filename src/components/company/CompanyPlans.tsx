import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { Coins, CopyPlus, GitBranch, Trash2 } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { MAX_PLANS, type CompaniesState } from '../../lib/company/companies';
import { addPlanFromNow, dividendYears, planState, removePlan, renamePlan, setPlanState, structureFigures, type HoursRates, type StructureFigures } from '../../lib/company/companyPlans';
import { fallbackSalaryCompany, hoursIncomes, takesHours, workWeeksInYear } from '../../lib/company/companyHours';
import { updateCompany, type CompanyHours } from '../../lib/company/companies';
import { CompanyHoursCard } from './CompanyHoursCard';
import { ME_ID } from '../../lib/company/companies';
import { CompanyDividends } from './CompanyDividends';
import { currentMonthKey } from '../../lib/date';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { SectionLabel } from '../ui/SectionLabel';
import { SegmentedControl } from '../ui/SegmentedControl';
import { IconButton, TextRow } from './companyPieces';
import { CompanyStructure } from './CompanyStructure';

/** Formue → Selskaper → Planer: copies of the structure to change and compare with today. */
export function CompanyPlans({ state, setState }: {
  state: CompaniesState;
  setState: Dispatch<SetStateAction<CompaniesState>>;
}) {
  const { t, formatCurrencyShort, grossAnnualIncome, employerCostConfig } = useFinance();
  const p = t.companiesPage.plans;
  const plans = useMemo(() => state.plans ?? [], [state.plans]);
  const [picked, setPicked] = useState<string | null>(null);
  const plan = plans.find((x) => x.id === picked) ?? plans[0];
  const planId = plan?.id;

  // Edits in the plan's editor go into the plan, never into today's structure.
  const setPlan: Dispatch<SetStateAction<CompaniesState>> = useCallback((u) => setState((s) => {
    const current = s.plans?.find((x) => x.id === planId);
    if (!current) return s;
    const before = planState(current);
    return setPlanState(s, current.id, typeof u === 'function' ? u(before) : u);
  }), [setState, planId]);

  const addPlan = () => {
    const id = crypto.randomUUID();
    setState((s) => addPlanFromNow(s, id, p.newName.replace('{n}', String((s.plans?.length ?? 0) + 1))));
    setPicked(id);
  };

  // The plan compares in a year the user picks. A plan with an operating AS
  // can pick this year and the next three (billed hours); by default the year
  // is next year when it has billed hours, else the first one from now in
  // which either structure pays a dividend.
  const thisYear = Number(currentMonthKey().slice(0, 4));
  const structure = useMemo(() => (plan ? planState(plan) : null), [plan]);
  const operating = useMemo(() => structure?.companies.filter(takesHours) ?? [], [structure]);
  const salaryPageCompany = structure ? fallbackSalaryCompany(structure) : null;
  const years = useMemo(() => {
    const ys = new Set(dividendYears([state, ...(plan ? [plan] : [])], thisYear));
    if (operating.length > 0) for (let y = thisYear; y <= thisYear + 3; y++) ys.add(y);
    return [...ys].sort((a, b) => a - b);
  }, [state, plan, thisYear, operating.length]);
  const [pickedYear, setPickedYear] = useState<number | null>(null);
  const firstPaying = years.find((y) => y > thisYear || [state, ...(plan ? [plan] : [])].some((s) => s.companies.some((c) => (c.dividend ?? 0) > 0 && c.dividendMonth?.startsWith(`${y}-`))));
  const year = pickedYear !== null && years.includes(pickedYear) ? pickedYear : salaryPageCompany !== null ? thisYear + 1 : firstPaying ?? thisYear;

  const rates = useMemo<HoursRates>(() => ({
    fallbackSalary: grossAnnualIncome,
    feriepengesatsPct: employerCostConfig.feriepengesatsPct,
    payrollTaxPct: employerCostConfig.payrollTaxPct,
  }), [grossAnnualIncome, employerCostConfig.feriepengesatsPct, employerCostConfig.payrollTaxPct]);
  const now = useMemo(() => structureFigures(state, year, rates), [state, year, rates]);
  const planNameOf = useCallback((id: string) => (id === ME_ID
    ? t.companiesPage.you
    : structure?.companies.find((x) => x.id === id)?.name || structure?.others.find((o) => o.id === id)?.name || t.companiesPage.newCompany), [structure, t]);
  const planned = useMemo(() => (structure ? structureFigures(structure, year, rates) : null), [structure, year, rates]);
  const hoursById = useMemo(() => new Map((structure ? hoursIncomes(structure, { ...rates, year }) : []).map((h) => [h.company.id, h.x])), [structure, rates, year]);
  const setHours = (id: string, k: keyof CompanyHours, v: number | undefined) => setPlan((s) => {
    const current = s.companies.find((c) => c.id === id)?.hours ?? {};
    return updateCompany(s, id, { hours: { ...current, [k]: v } });
  });

  const rows: { label: string; key: keyof StructureFigures; count?: boolean }[] = [
    { label: p.rowCompanies, key: 'companies', count: true },
    { label: p.rowValue, key: 'value' },
    { label: p.rowWealth, key: 'wealthBase' },
    { label: p.rowCost, key: 'yearlyCost' },
    { label: p.rowHoursRevenue.replace('{year}', String(year)), key: 'hoursRevenue' },
    { label: p.rowHoursSalaryNet.replace('{year}', String(year)), key: 'hoursSalaryNet' },
    { label: p.rowHoursResult.replace('{year}', String(year)), key: 'hoursResultAfterTax' },
    { label: p.rowDividendNet.replace('{year}', String(year)), key: 'dividendNet' },
    { label: p.rowDividendTax.replace('{year}', String(year)), key: 'dividendTax' },
  ];
  const fmt = (v: number, count?: boolean) => (count ? String(v) : formatCurrencyShort(Math.round(v)));
  const cell = 'py-2 px-2 text-right font-mono tabular-nums text-[13px]';

  return (
    <div className="space-y-6 md:space-y-7">
      <Card padding="md">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
          <SectionLabel as="h2" icon={<GitBranch />}>{p.title}</SectionLabel>
          <Button size="sm" variant="secondary" leadingIcon={<CopyPlus size={14} />} onClick={addPlan} disabled={plans.length >= MAX_PLANS}>
            {p.add}
          </Button>
        </div>
        <p className="text-[13px] max-w-3xl" style={{ color: 'var(--text-2)' }}>{p.hint}</p>
        {plans.length > 1 && (
          <div className="mt-4">
            <SegmentedControl<string>
              role="radiogroup"
              ariaLabel={p.pick}
              value={plan?.id ?? ''}
              onChange={setPicked}
              items={plans.map((x) => ({ value: x.id, label: x.name || p.unnamed }))}
            />
          </div>
        )}
        {plans.length >= MAX_PLANS && <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{p.limit.replace('{n}', String(MAX_PLANS))}</p>}
      </Card>

      {plan && structure && planned ? (
        <>
          <Card padding="md">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div className="flex items-end gap-2 flex-1 min-w-[220px] max-w-md">
                <div className="flex-1 min-w-0">
                  <TextRow label={p.name} value={plan.name} onCommit={(name) => setState((s) => renamePlan(s, plan.id, name))} />
                </div>
                <IconButton
                  label={`${p.delete} ${plan.name || p.unnamed}`}
                  onClick={() => { if (window.confirm(p.deleteConfirm)) { setState((s) => removePlan(s, plan.id)); setPicked(null); } }}
                >
                  <Trash2 />
                </IconButton>
              </div>
              {years.length > 1 && (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.12em] mb-1.5" style={{ color: 'var(--text-3)' }}>{p.yearLabel}</div>
                  <SegmentedControl<string>
                    role="radiogroup"
                    ariaLabel={p.yearLabel}
                    value={String(year)}
                    onChange={(v) => setPickedYear(Number(v))}
                    items={years.map((y) => ({ value: String(y), label: String(y) }))}
                  />
                </div>
              )}
            </div>
          </Card>

          {operating.map((co) => (
            <CompanyHoursCard
              key={`hours-${plan.id}-${co.id}`}
              company={co}
              x={hoursById.get(co.id) ?? null}
              weeksInYear={workWeeksInYear(year)}
              usesSalaryPage={salaryPageCompany === null || salaryPageCompany === co.id}
              onHours={(k, v) => setHours(co.id, k, v)}
              onYearlyCost={(v) => setPlan((s) => updateCompany(s, co.id, { yearlyCost: v }))}
            />
          ))}

          <Card padding="md">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px]">
                <caption className="sr-only">{p.compare.replace('{plan}', plan.name || p.unnamed)}</caption>
                <thead>
                  <tr className="text-[11px] uppercase tracking-[0.1em]" style={{ color: 'var(--text-3)' }}>
                    <th scope="col" className="py-2 pr-2 text-left font-semibold" />
                    <th scope="col" className="py-2 px-2 text-right font-semibold">{p.now}</th>
                    <th scope="col" className="py-2 px-2 text-right font-semibold">{plan.name || p.unnamed}</th>
                    <th scope="col" className="py-2 pl-2 text-right font-semibold">{p.diff}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const a = now[r.key];
                    const b = planned[r.key];
                    const d = b - a;
                    return (
                      <tr key={r.key} className="border-t" style={{ borderColor: 'var(--border)' }}>
                        <th scope="row" className="py-2 pr-2 text-left text-[13px] font-normal" style={{ color: 'var(--text-2)' }}>{r.label}</th>
                        <td className={cell} style={{ color: 'var(--text-1)' }}>{fmt(a, r.count)}</td>
                        <td className={cell} style={{ color: 'var(--text-1)' }}>{fmt(b, r.count)}</td>
                        <td className={`${cell} pr-0`} style={{ color: Math.abs(d) < 0.5 ? 'var(--text-3)' : 'var(--text-1)' }}>
                          {Math.abs(d) < 0.5 ? '–' : `${d > 0 ? '+' : '−'}${fmt(Math.abs(d), r.count)}`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{p.note}</p>
          </Card>

          <CompanyStructure key={plan.id} state={structure} setState={setPlan} title={p.structureOf.replace('{plan}', plan.name || p.unnamed)} />

          <div>
            <SectionLabel icon={<Coins />} className="mb-3">{p.dividendsOf.replace('{plan}', plan.name || p.unnamed)}</SectionLabel>
            <CompanyDividends key={`div-${plan.id}`} state={structure} setState={setPlan} nameOf={planNameOf} inPlan />
          </div>
        </>
      ) : (
        <p className="text-[14px]" style={{ color: 'var(--text-2)' }}>{p.empty}</p>
      )}
    </div>
  );
}
