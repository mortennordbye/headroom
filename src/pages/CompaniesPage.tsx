import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Building2, Coins, LayoutGrid, List, Network, Trash2, User, Workflow } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import {
  ME_ID, MAX_COMPANIES, MAX_OTHER_OWNERS, autoLayout, placeBoxes, directHoldings, summarizeCompanies, companyValue, ownersOf, removeBox, sanitizeCompanies,
  type CompaniesState,
} from '../lib/companies';
import { WEALTH_PARAMS } from '../lib/norwegianTax';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { SectionLabel } from '../components/ui/SectionLabel';
import { SummaryTile } from '../components/ui/SummaryTile';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { Skeleton } from '../components/ui/Skeleton';
import { Badge, IconButton } from '../components/companyPieces';
import { CompanyPanel } from '../components/CompanyPanel';
import { CompanyDividends } from '../components/CompanyDividends';

const newId = () => crypto.randomUUID();
const CompanyBoard = lazy(() => import('../components/CompanyBoard'));

/** A name field without a visible label (the list heading names it), committed on blur. */
function NameInput({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(value); }, [value]);
  return (
    <input
      type="text"
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onCommit(draft.trim())}
      className="w-full h-10 px-3 rounded-[8px] text-[14px] outline-none border"
      style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
    />
  );
}

const CompaniesPage: React.FC = () => {
  const { t, companies: state, setCompanies, formatCurrency, formatCurrencyShort } = useFinance();
  const c = t.companiesPage;
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [hubTab, setHubTab] = useState<'structure' | 'dividends'>('structure');
  const selected = state.companies.find((x) => x.id === picked) ?? state.companies[0];

  const summary = useMemo(() => summarizeCompanies(state), [state]);
  const holdings = useMemo(() => directHoldings(state), [state]);
  const sharesRatePct = Math.round(WEALTH_PARAMS.sharesRate * 100);
  const wealthBase = Math.round(summary.wealthShares * WEALTH_PARAMS.sharesRate + summary.wealthOther);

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

  const update = (fn: (s: CompaniesState) => CompaniesState) => setCompanies((s) => fn(s));
  const addCompany = () => {
    const id = newId();
    update((s) => sanitizeCompanies({
      ...s,
      companies: [...s.companies, { id, name: c.newCompany, form: 'AS', role: 'other' }],
      links: [...s.links, { owner: ME_ID, company: id, pct: 100 }],
    }));
    setPicked(id);
  };
  const addPerson = () => update((s) => sanitizeCompanies({ ...s, others: [...s.others, { id: newId(), name: c.newPerson }] }));
  const renamePerson = (id: string, name: string) =>
    update((s) => sanitizeCompanies({ ...s, others: s.others.map((o) => (o.id === id ? { ...o, name } : o)) }));

  const muted = { color: 'var(--text-3)' };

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
      ) : (
      <Card padding="md">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <SectionLabel icon={<Network />}>{c.structure}</SectionLabel>
          <div className="flex flex-wrap items-center gap-2">
            {view === 'board' && state.companies.length > 0 && (
              <Button size="sm" variant="secondary" leadingIcon={<Workflow size={14} />} onClick={() => update((s) => placeBoxes(s, autoLayout(s)))}>
                {c.arrange}
              </Button>
            )}
            <SegmentedControl<'board' | 'list'>
              role="radiogroup"
              ariaLabel={c.viewLabel}
              value={view}
              onChange={setView}
              items={[
                { value: 'board', label: c.viewBoard, icon: <LayoutGrid size={13} /> },
                { value: 'list', label: c.viewList, icon: <List size={13} /> },
              ]}
            />
            <Button size="sm" variant="secondary" leadingIcon={<Building2 size={14} />} onClick={addCompany} disabled={state.companies.length >= MAX_COMPANIES}>
              {c.addCompany}
            </Button>
            <Button size="sm" variant="secondary" leadingIcon={<User size={14} />} onClick={addPerson} disabled={state.others.length >= MAX_OTHER_OWNERS}>
              {c.addPerson}
            </Button>
          </div>
        </div>
        {(state.companies.length >= MAX_COMPANIES || state.others.length >= MAX_OTHER_OWNERS) && (
          <p className="mb-3 text-[12px]" style={muted}>{c.limit.replaceAll('{n}', String(MAX_COMPANIES))}</p>
        )}

        {state.companies.length === 0 ? (
          <p className="text-[14px] py-6" style={{ color: 'var(--text-2)' }}>{c.empty}</p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_400px] gap-6">
            <div className="min-w-0">
              {view === 'board' ? (
                <>
                  <Suspense fallback={<Skeleton className="h-[520px] w-full" />}>
                    <CompanyBoard state={state} setState={setCompanies} selectedId={selected?.id} onSelect={setPicked} myValue={summary.value} nameOf={nameOf} />
                  </Suspense>
                  <p className="mt-2 text-[12px]" style={muted}>{c.boardHint}</p>
                </>
              ) : (
              <ul>
                {state.companies.map((co) => {
                  const active = co.id === selected?.id;
                  const owners = ownersOf(state, co.id);
                  return (
                    <li key={co.id} className="border-t first:border-t-0" style={{ borderColor: 'var(--border)' }}>
                      <button
                        type="button"
                        onClick={() => setPicked(co.id)}
                        aria-current={active ? 'true' : undefined}
                        className="w-full text-left flex items-center justify-between gap-3 px-3 py-2.5 rounded-[8px] transition-colors"
                        style={{ background: active ? 'var(--bg-2)' : undefined }}
                      >
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[14px] font-medium [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>{co.name || c.newCompany}</span>
                            <Badge>{c.forms[co.form]}</Badge>
                            {co.role !== 'other' && <Badge tone="brass">{c.roles[co.role]}</Badge>}
                          </span>
                          <span className="block text-[12px] mt-0.5" style={muted}>
                            {owners.length === 0
                              ? c.noOwners
                              : `${c.ownedBy} ${owners.map((l) => `${nameOf(l.owner)} · ${Math.round(l.pct * 10) / 10} %`).join(', ')}`}
                          </span>
                        </span>
                        <span className="shrink-0 text-right font-mono tabular-nums text-[13px]" style={{ color: 'var(--text-1)' }}>
                          {co.value === undefined && co.equity !== undefined && <span className="mr-1 text-[11px]" style={muted}>{c.equityShort}</span>}
                          {formatCurrencyShort(companyValue(co))}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              )}

              {state.others.length > 0 && (
                <div className="mt-6">
                  <SectionLabel className="mb-2">{c.otherOwners}</SectionLabel>
                  <ul className="space-y-2">
                    {state.others.map((o) => (
                      <li key={o.id} className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                          <NameInput label={c.otherOwner} value={o.name} onCommit={(name) => renamePerson(o.id, name)} />
                        </div>
                        <IconButton label={`${c.delete} ${o.name}`} onClick={() => update((s) => removeBox(s, o.id))}>
                          <Trash2 />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {selected ? (
              <div className="min-w-0 lg:border-l lg:pl-6" style={{ borderColor: 'var(--border)' }}>
                <CompanyPanel
                  key={selected.id}
                  state={state}
                  setState={setCompanies}
                  company={selected}
                  holding={holdings.find((h) => h.company.id === selected.id)}
                  nameOf={nameOf}
                />
              </div>
            ) : (
              <p className="text-[13px]" style={muted}>{c.selectHint}</p>
            )}
          </div>
        )}
      </Card>
      )}
    </div>
  );
};

export default CompaniesPage;
