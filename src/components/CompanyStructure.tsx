import { Suspense, lazy, useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { Building2, LayoutGrid, List, Network, Trash2, User, Workflow } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import {
  ME_ID, MAX_COMPANIES, MAX_OTHER_OWNERS, autoLayout, placeBoxes, directHoldings, summarizeCompanies, companyValue, ownersOf, removeBox, sanitizeCompanies,
  type CompaniesState,
} from '../lib/companies';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { SectionLabel } from './ui/SectionLabel';
import { SegmentedControl } from './ui/SegmentedControl';
import { Skeleton } from './ui/Skeleton';
import { Badge, IconButton } from './companyPieces';
import { CompanyPanel } from './CompanyPanel';

const newId = () => crypto.randomUUID();
const CompanyBoard = lazy(() => import('./CompanyBoard'));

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

/** Editor for a company structure (today's, or a plan's): board or list, other owners and the selected company. */
export function CompanyStructure({ state, setState, title, inPlan = false }: {
  state: CompaniesState;
  setState: Dispatch<SetStateAction<CompaniesState>>;
  title?: string;
  /** The structure is a plan's (Planer). */
  inPlan?: boolean;
}) {
  const { t, formatCurrencyShort } = useFinance();
  const c = t.companiesPage;
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<'board' | 'list'>('board');
  const selected = state.companies.find((x) => x.id === picked) ?? state.companies[0];
  const summary = useMemo(() => summarizeCompanies(state), [state]);
  const holdings = useMemo(() => directHoldings(state), [state]);

  const nameOf = useCallback((id: string) => (id === ME_ID
    ? c.you
    : state.companies.find((x) => x.id === id)?.name || state.others.find((o) => o.id === id)?.name || c.newCompany), [state, c]);

  const update = (fn: (s: CompaniesState) => CompaniesState) => setState((s) => fn(s));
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
    <Card padding="md">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <SectionLabel icon={<Network />}>{title ?? c.structure}</SectionLabel>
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
                  <CompanyBoard state={state} setState={setState} selectedId={selected?.id} onSelect={setPicked} myValue={summary.value} nameOf={nameOf} />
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
                setState={setState}
                company={selected}
                holding={holdings.find((h) => h.company.id === selected.id)}
                nameOf={nameOf}
                inPlan={inPlan}
              />
            </div>
          ) : (
            <p className="text-[13px]" style={muted}>{c.selectHint}</p>
          )}
        </div>
      )}
    </Card>
  );
}
