import { useState, type Dispatch, type SetStateAction } from 'react';
import { Clock, Download, Trash2, X } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import {
  ME_ID, ownersOf, possibleOwners, freePct, setOwnership, removeOwnership, updateCompany, removeBox, ownedPct, formFromBrreg,
  COMPANY_FORMS, COMPANY_ROLES,
  type CompaniesState, type Company, type CompanyForm, type CompanyHours, type CompanyRole, type DirectHolding,
} from '../lib/companies';
import { DEFAULT_HOURS_PER_WEEK, DEFAULT_OWNER_PENSION_PCT, fallbackSalaryCompany, takesHours } from '../lib/companyHours';
import { fetchBrreg } from '../lib/companyAccounts';
import { isValidOrgnr } from '../lib/validators';
import { intlLocale } from '../i18n/locale';
import { Button } from './ui/Button';
import { NumberRow } from './ui/NumberRow';
import { SegmentedControl } from './ui/SegmentedControl';
import { SectionLabel } from './ui/SectionLabel';
import { Badge, IconButton, InlineNumber, TextRow } from './companyPieces';

const FIELD_CLASS = 'w-full rounded-[8px] px-3 h-10 text-[14px] outline-none border';
const FIELD_STYLE = { background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' };

/** The selected company on Formue → Selskaper: its facts, owners and figures. */
export function CompanyPanel({ state, setState, company, holding, nameOf, inPlan = false }: {
  state: CompaniesState;
  setState: Dispatch<SetStateAction<CompaniesState>>;
  company: Company;
  /** The user's direct share of this company, when there is one. */
  holding?: DirectHolding;
  nameOf: (id: string) => string;
  /** The company is in a plan: an operating AS then takes income from hours. */
  inPlan?: boolean;
}) {
  const { t, demoMode, lang, formatCurrency, grossAnnualIncome } = useFinance();
  const c = t.companiesPage;
  const id = company.id;
  const patch = (p: Partial<Omit<Company, 'id'>>) => setState((s) => updateCompany(s, id, p));
  const setHours = (k: keyof CompanyHours, v: number | undefined) => setState((s) => {
    const current = s.companies.find((x) => x.id === id)?.hours ?? {};
    return updateCompany(s, id, { hours: { ...current, [k]: v } });
  });

  const [orgnrDraft, setOrgnrDraft] = useState(company.orgnr ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const orgnr = orgnrDraft.replace(/\s/g, '');
  const orgnrValid = isValidOrgnr(orgnr);
  const orgnrInvalid = orgnr.length >= 9 && !orgnrValid;

  const fetchFromRegister = async () => {
    if (!orgnrValid) return;
    if (demoMode) { setNotice(c.fetchDemo); return; }
    setBusy(true);
    setNotice(null);
    const r = await fetchBrreg(orgnr);
    setBusy(false);
    if (r.kind === 'accounts') {
      const a = r.accounts;
      patch({
        orgnr, name: a.name || company.name, form: formFromBrreg(a.formCode),
        equity: a.equity ?? company.equity, annualResult: a.annualResult ?? company.annualResult, accountsYear: a.year,
      });
      if (r.stale) setNotice(c.fetchStale.replace('{date}', new Date(a.fetchedAt).toLocaleDateString(intlLocale(lang))));
    } else if (r.kind === 'noAccounts') {
      patch({ orgnr, name: r.name || company.name, form: formFromBrreg(r.formCode) });
      setNotice(c.fetchNoAccounts.replace('{name}', r.name || orgnr));
    } else {
      setNotice(r.kind === 'notFound' ? c.fetchNotFound : r.kind === 'invalid' ? c.invalidOrgnr : c.fetchUnavailable);
    }
  };

  const owners = ownersOf(state, id);
  const candidates = possibleOwners(state, id);
  const total = ownedPct(state, id);
  const parentCompanies = owners.filter((l) => l.owner !== ME_ID && state.companies.some((x) => x.id === l.owner));
  const fromRegister = company.accountsYear !== undefined
    ? <Badge>{c.fromBrreg.replace('{year}', String(company.accountsYear))}</Badge>
    : undefined;
  const muted = { color: 'var(--text-3)' };
  // The salary page's gross is the blank salary of one company only (the first with billed hours).
  const fallbackOwner = fallbackSalaryCompany(state);
  const usesSalaryPage = fallbackOwner === null || fallbackOwner === id;

  return (
    <div className="space-y-5">
      <div className="flex items-end gap-2">
        <div className="flex-1 min-w-0">
          <TextRow label={c.name} value={company.name} onCommit={(name) => patch({ name })} />
        </div>
        <Button size="md" variant="secondary" leadingIcon={<Trash2 size={14} />} onClick={() => setState((s) => removeBox(s, id))}>
          {c.delete}
        </Button>
      </div>

      <div>
        <label htmlFor={`orgnr-${id}`} className="block mb-2 text-[11px] font-semibold uppercase tracking-[0.12em]" style={muted}>{c.orgnr}</label>
        <div className="flex gap-2">
          <input
            id={`orgnr-${id}`}
            type="text"
            inputMode="numeric"
            value={orgnrDraft}
            onChange={(e) => setOrgnrDraft(e.target.value)}
            onBlur={() => { if (orgnrValid || orgnr === '') patch({ orgnr: orgnr || undefined }); }}
            aria-invalid={orgnrInvalid}
            className={`${FIELD_CLASS} font-mono`}
            style={FIELD_STYLE}
          />
          <Button size="md" variant="secondary" leadingIcon={<Download size={14} />} disabled={!orgnrValid || busy} onClick={fetchFromRegister}>
            {busy ? c.fetching : c.fetch}
          </Button>
        </div>
        {(orgnrInvalid || notice) && (
          <p className="mt-2 text-[12px]" role="status" style={{ color: orgnrInvalid ? 'var(--negative)' : 'var(--text-2)' }}>
            {orgnrInvalid ? c.invalidOrgnr : notice}
          </p>
        )}
      </div>

      <div>
        <SectionLabel className="mb-2">{c.form}</SectionLabel>
        <SegmentedControl<CompanyForm>
          role="radiogroup"
          ariaLabel={c.form}
          value={company.form}
          onChange={(form) => patch({ form })}
          items={COMPANY_FORMS.map((f) => ({ value: f, label: c.forms[f] }))}
        />
      </div>

      <div>
        <SectionLabel className="mb-2">{c.role}</SectionLabel>
        <SegmentedControl<CompanyRole>
          role="radiogroup"
          ariaLabel={c.role}
          value={company.role}
          onChange={(role) => patch({ role })}
          items={COMPANY_ROLES.map((r) => ({ value: r, label: c.roles[r] }))}
        />
      </div>

      <div>
        <SectionLabel className="mb-2">{c.ownedBy}</SectionLabel>
        {owners.length === 0 && <p className="text-[13px]" style={muted}>{c.noOwners}</p>}
        <ul className="space-y-1">
          {owners.map((l) => (
            <li key={l.owner} className="flex items-center justify-between gap-2 text-[13px]" style={{ color: 'var(--text-1)' }}>
              <span className="min-w-0 [overflow-wrap:anywhere]">{nameOf(l.owner)}</span>
              <span className="flex items-center gap-1 shrink-0 font-mono" style={{ color: 'var(--text-2)' }}>
                {company.form === 'ENK'
                  ? '100 %'
                  : <InlineNumber
                      value={l.pct}
                      suffix="%"
                      ariaLabel={c.shareOf.replace('{name}', nameOf(l.owner))}
                      accept={(pct) => pct > 0 && pct <= 100}
                      onCommit={(pct) => setState((s) => setOwnership(s, l.owner, id, pct))}
                    />}
                {company.form !== 'ENK' && (
                  <IconButton label={c.removeOwner.replace('{name}', nameOf(l.owner))} onClick={() => setState((s) => removeOwnership(s, l.owner, id))}>
                    <X />
                  </IconButton>
                )}
              </span>
            </li>
          ))}
        </ul>
        {candidates.length > 0 && freePct(state, id) === 0 && (
          <p className="mt-2 text-[12px]" style={muted}>{c.fullyOwned}</p>
        )}
        {candidates.length > 0 && freePct(state, id) > 0 && (
          <select
            aria-label={c.addOwner}
            value=""
            onChange={(e) => {
              const owner = e.target.value;
              if (owner) setState((s) => (freePct(s, id) > 0 ? setOwnership(s, owner, id, freePct(s, id)) : s));
            }}
            className={`${FIELD_CLASS} mt-2`}
            style={FIELD_STYLE}
          >
            <option value="">{c.addOwner}</option>
            {candidates.map((o) => <option key={o} value={o}>{nameOf(o)}</option>)}
          </select>
        )}
        {total > 100 + 1e-9 && (
          <p className="mt-2 text-[12px]" style={{ color: 'var(--warning)' }}>
            {c.overOwned.replace('{pct}', String(Math.round(total * 10) / 10))}
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4">
        <NumberRow
          label={c.equity}
          badge={fromRegister}
          value={company.equity ?? null}
          suffix="kr"
          onCommit={(equity) => { if (equity !== company.equity) patch({ equity, accountsYear: undefined }); }}
          onBlank={() => { if (company.equity !== undefined) patch({ equity: undefined, accountsYear: undefined }); }}
        />
        <NumberRow
          label={c.annualResult}
          badge={fromRegister}
          value={company.annualResult ?? null}
          suffix="kr"
          onCommit={(annualResult) => { if (annualResult !== company.annualResult) patch({ annualResult, accountsYear: undefined }); }}
          onBlank={() => { if (company.annualResult !== undefined) patch({ annualResult: undefined, accountsYear: undefined }); }}
        />
        <NumberRow
          label={c.taxValue}
          value={company.taxValue ?? null}
          suffix="kr"
          onCommit={(taxValue) => patch({ taxValue })}
          onBlank={() => patch({ taxValue: undefined })}
        />
        <NumberRow
          label={c.value}
          value={company.value ?? null}
          placeholder={c.valuePlaceholder}
          suffix="kr"
          onCommit={(value) => patch({ value })}
          onBlank={() => patch({ value: undefined })}
        />
        <NumberRow
          label={c.yearlyCost}
          value={company.yearlyCost ?? null}
          placeholder={c.yearlyCostPlaceholder}
          suffix="kr"
          onCommit={(v) => patch({ yearlyCost: Math.max(0, v) })}
          onBlank={() => patch({ yearlyCost: undefined })}
        />
      </div>

      {inPlan && takesHours(company) && (
        <div className="pt-4 border-t space-y-3" style={{ borderColor: 'var(--border)' }}>
          <div>
            <SectionLabel icon={<Clock />}>{c.hoursTitle}</SectionLabel>
            <p className="mt-1 text-[12px]" style={{ color: 'var(--text-2)' }}>{c.hoursHint}</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <NumberRow label={c.hoursRate} suffix={c.hoursRateSuffix} value={company.hours?.rate ?? null}
              onCommit={(v) => setHours('rate', Math.max(0, v))} onBlank={() => setHours('rate', undefined)} />
            <NumberRow label={c.hoursWeeks} suffix={c.hoursWeeksSuffix} value={company.hours?.weeks ?? null}
              onCommit={(v) => setHours('weeks', Math.max(0, v))} onBlank={() => setHours('weeks', undefined)} />
            <NumberRow label={c.hoursPerWeek} value={company.hours?.hoursPerWeek ?? null} placeholder={DEFAULT_HOURS_PER_WEEK.toLocaleString(intlLocale(lang))}
              onCommit={(v) => setHours('hoursPerWeek', Math.max(0, v))} onBlank={() => setHours('hoursPerWeek', undefined)} />
            <NumberRow label={c.hoursPension} suffix="%" value={company.hours?.pensionPct ?? null} placeholder={String(DEFAULT_OWNER_PENSION_PCT)}
              onCommit={(v) => setHours('pensionPct', Math.max(0, v))} onBlank={() => setHours('pensionPct', undefined)} />
          </div>
          <div>
            <NumberRow label={c.hoursSalary} suffix={c.hoursSalarySuffix} value={company.hours?.salary ?? null} placeholder={String(usesSalaryPage ? Math.round(grossAnnualIncome) : 0)}
              onCommit={(v) => setHours('salary', Math.max(0, v))} onBlank={() => setHours('salary', undefined)} />
            <p className="mt-1 text-[12px]" style={muted}>{usesSalaryPage ? c.hoursSalaryHint : c.hoursSalaryHintOther}</p>
          </div>
        </div>
      )}

      {holding && (
        <div className="flex items-center justify-between gap-3 pt-3 border-t text-[13px]" style={{ borderColor: 'var(--border)' }}>
          <span style={{ color: 'var(--text-2)' }}>
            {c.yourShare} · {Math.round(holding.pct * 10) / 10} %
            {holding.taxValueEstimated && company.form !== 'ENK' && <span className="ml-2 text-[11px]" style={muted}>{c.estimated}</span>}
          </span>
          <span className="font-mono tabular-nums font-semibold" style={{ color: 'var(--text-1)' }}>{formatCurrency(holding.value)}</span>
        </div>
      )}

      {company.form === 'ENK' && <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{c.enkNote}</p>}
      {parentCompanies.length > 0 && (
        <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>
          {c.countedInParent
            .replace('{name}', company.name || c.newCompany)
            .replace('{parents}', parentCompanies.map((l) => nameOf(l.owner)).join(', '))}
        </p>
      )}
    </div>
  );
}
