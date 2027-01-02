import React, { useCallback, useMemo, useState } from 'react';
import { Coins, GitBranch, Network } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { ME_ID, summarizeCompanies } from '../lib/company/companies';
import { wealthTaxParams } from '../lib/norwegianTax';
import { SummaryTile } from '../components/ui/SummaryTile';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { CompanyStructure } from '../components/company/CompanyStructure';
import { CompanyDividends } from '../components/company/CompanyDividends';
import { CompanyPlans } from '../components/company/CompanyPlans';

const CompaniesPage: React.FC = () => {
  const { t, companies: state, setCompanies, formatCurrency, formatCurrencyShort } = useFinance();
  const c = t.companiesPage;
  const [hubTab, setHubTab] = useState<'structure' | 'dividends' | 'plans'>('structure');

  const summary = useMemo(() => summarizeCompanies(state), [state]);
  const sharesRatePct = Math.round(wealthTaxParams().sharesRate * 100);
  const wealthBase = Math.round(summary.wealthShares * wealthTaxParams().sharesRate + summary.wealthOther);

  const nameOf = useCallback((id: string) => (id === ME_ID
    ? c.you
    : state.companies.find((x) => x.id === id)?.name || state.others.find((o) => o.id === id)?.name || c.newCompany), [state, c]);

  const count = (n: number, label: string) => (n > 0 ? label.replace('{n}', String(n)) : null);
  const countSub = [
    count(state.companies.filter((x) => x.role === 'holding').length, c.countHolding),
    count(state.companies.filter((x) => x.form === 'AS' && x.role !== 'holding').length, c.countAs),
    count(state.companies.filter((x) => x.form === 'ENK').length, c.countEnk),
    count(state.companies.filter((x) => x.form === 'other' && x.role !== 'holding').length, c.countOther),
    count(state.others.length, c.countOwners),
  ].filter(Boolean).join(' · ');


  return (
    <div className="space-y-6 md:space-y-7">
      {/* Selskaper hub: the structure, and the dividends through it */}
      <SegmentedControl
        role="tablist"
        ariaLabel={c.hubLabel}
        value={hubTab}
        onChange={setHubTab}
        items={[
          { value: 'structure', label: c.hubStructure, icon: <Network size={14} strokeWidth={1.75} /> },
          { value: 'dividends', label: c.hubDividends, icon: <Coins size={14} strokeWidth={1.75} /> },
          { value: 'plans', label: c.hubPlans, icon: <GitBranch size={14} strokeWidth={1.75} /> },
        ]}
      />

      <header className="max-w-4xl">
        <div className="text-[12px] uppercase tracking-[0.16em] font-semibold mb-3" style={{ color: 'var(--accent)' }}>
          {c.kicker}
        </div>
        <h1 className="font-serif text-4xl md:text-6xl font-medium leading-[1.05] tracking-[-0.01em]">
          {c.heroBefore}<em className="font-serif italic" style={{ color: 'var(--brass)' }}>{c.heroEm}</em>{c.heroAfter}
        </h1>
        <p className="mt-3 text-[15px] leading-[1.55] max-w-2xl" style={{ color: 'var(--text-2)' }}>{c.heroSub}</p>
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4">
        <SummaryTile label={c.tileValue} value={formatCurrency(summary.value)} sub={c.tileValueSub} />
        <SummaryTile
          label={c.tileWealth}
          value={formatCurrency(wealthBase)}
          sub={[
            summary.wealthShares > 0 ? c.tileWealthShares.replace('{pct}', String(sharesRatePct)).replace('{v}', formatCurrencyShort(summary.wealthShares)) : null,
            summary.wealthOther > 0 ? c.tileWealthEnk.replace('{v}', formatCurrencyShort(summary.wealthOther)) : null,
          ].filter(Boolean).join(' · ') || undefined}
        />
        <SummaryTile label={c.tileCount} value={String(state.companies.length)} sub={countSub || undefined} />
      </div>

      {hubTab === 'dividends' ? (
        <CompanyDividends state={state} setState={setCompanies} nameOf={nameOf} />
      ) : hubTab === 'plans' ? (
        <CompanyPlans state={state} setState={setCompanies} />
      ) : (
      <CompanyStructure state={state} setState={setCompanies} />
      )}
    </div>
  );
};

export default CompaniesPage;
