import { useId, useMemo, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ChevronDown } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { calcCompany, onCommission, type CompanyContext, type CompanyLevers, type CompanyModel, type CompanyResult } from '../lib/companyCost';
import { CLIENT_LOSS_MAX_MONTHS, DEFAULT_CLIENT_LOSS, type CompanyClientLoss } from '../lib/companyClientLoss';
import { chooseScenario, companyScenarios, SCENARIO_LEVERS, type CompanyScenarioKey } from '../lib/companyScenarios';
import { Gives, GivesNum } from './CompanyBlocks';
import { fill } from './companyBlockNav';
import { useCompanyFormat } from './companyFormat';
import { NumberRow } from './ui/NumberRow';
import { SectionLabel } from './ui/SectionLabel';

/** The levers a ready scenario moves, in the order the page names them. */
const LEVER_ORDER: Partial<Record<CompanyScenarioKey, (keyof CompanyLevers)[]>> = {
  quietMarket: ['utilizationPp', 'ratePct', 'realizationPp'],
  costlierPeople: ['salaryPct', 'ratePct'],
  goodYear: ['utilizationPp', 'ratePct', 'salaryPct'],
};

/** "Velg et scenario": the ready choices with the operating result of each, and the fields of a lost client. */
export function CompanyScenarios({ model, setModel, ctx, result }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  ctx: CompanyContext;
  result: CompanyResult;
}) {
  const { t } = useFinance();
  const c = t.companyModel;
  const s = c.scenarios;
  const { locale, nf, short, amount, signed } = useCompanyFormat();
  const uid = useId();
  const rows = useMemo(() => companyScenarios(model, ctx), [model, ctx]);
  const loss = model.clientLoss ?? DEFAULT_CLIENT_LOSS;
  const months = useMemo(
    () => Array.from({ length: 12 }, (_, m) => new Date(2020, m, 1).toLocaleDateString(locale, { month: 'long' })),
    [locale],
  );

  const lossText = (loss.fromMonth - 1 + loss.months > 12 ? s.lossRestOfYear : loss.months === 1 ? s.lossOneMonth : s.lossMonths)
    .replace('{pct}', short(loss.sharePct)).replace('{months}', String(loss.months)).replace('{month}', months[loss.fromMonth - 1]);
  const text = (key: CompanyScenarioKey) => (key === 'baseline' ? c.whatIfLeversZero
    : key === 'clientLoss' ? lossText
      : LEVER_ORDER[key]!.map((l) => s.levers[l].replace('{v}', signed(SCENARIO_LEVERS[key][l], nf))).join(' · '));
  const tone = (change: number) => (Math.abs(change) < 0.5 ? 'var(--text-3)' : change < 0 ? 'var(--negative)' : 'var(--positive)');
  const setLoss = (patch: Partial<CompanyClientLoss>) => setModel((m) => ({ ...m, clientLoss: { ...DEFAULT_CLIENT_LOSS, ...m.clientLoss, active: true, ...patch } }));

  return (
    <div className="mb-6" data-testid="company-scenarios">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
        <SectionLabel id={`${uid}-title`}>{s.title}</SectionLabel>
        <span className="text-[12px] font-mono" style={{ color: 'var(--text-3)' }}>{s.unit}</span>
      </div>
      <p className="mt-3 mb-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{s.intro}</p>
      <div role="radiogroup" aria-labelledby={`${uid}-title`} className="space-y-2.5">
        {rows.map((row) => (
          <label
            key={row.key}
            data-scenario={row.key}
            className="relative rounded-[8px] px-3.5 py-2.5 flex items-center gap-3 border cursor-pointer has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--forest-light)]"
            style={{ background: row.active ? 'var(--accent-bg)' : 'var(--surface-2)', borderColor: row.active ? 'var(--accent)' : 'transparent' }}
          >
            <input
              type="radio"
              name={`${uid}-scenario`}
              className="sr-only"
              aria-label={s.names[row.key]}
              aria-describedby={`${uid}-${row.key}`}
              checked={row.active}
              onChange={() => setModel((m) => chooseScenario(m, row.key))}
            />
            <span aria-hidden className="shrink-0 w-3.5 h-3.5 rounded-full" style={{ border: row.active ? '4px solid var(--accent)' : '1.5px solid var(--text-3)' }} />
            <span id={`${uid}-${row.key}`} className="flex-1 min-w-0 flex items-center gap-3">
              <span className="flex-1 min-w-0">
                <span className="block text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>{s.names[row.key]}</span>
                <span className="block text-[11px] font-mono [overflow-wrap:anywhere]" style={{ color: 'var(--text-3)' }}>{text(row.key)}</span>
              </span>
              <span className="shrink-0 font-mono tabular-nums text-right">
                <span className="block text-[13px]" style={{ color: 'var(--text-1)' }}>{amount(row.ebit)}</span>
                <span className="block text-[11px]" style={{ color: row.key === 'baseline' ? 'var(--text-3)' : tone(row.change) }}>
                  {row.key === 'baseline' ? s.ebit : Math.abs(row.change) < 0.5 ? amount(0) : signed(row.change, amount)}
                </span>
              </span>
            </span>
          </label>
        ))}
      </div>
      {loss.active && (
        <>
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3" data-testid="client-loss">
            <NumberRow label={s.fieldShare} suffix={s.unitShare} value={loss.sharePct} onCommit={(v) => setLoss({ sharePct: Math.min(100, Math.max(0, v)) })} />
            <NumberRow label={s.fieldMonths} suffix={s.unitMonths} value={loss.months} onCommit={(v) => setLoss({ months: Math.round(Math.min(CLIENT_LOSS_MAX_MONTHS, Math.max(0, v))) })} />
            <div>
              <label htmlFor={`${uid}-from`} className="block mb-2 text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{s.fieldFrom}</label>
              <div className="relative">
                <select
                  id={`${uid}-from`}
                  value={loss.fromMonth}
                  onChange={(e) => setLoss({ fromMonth: Number(e.target.value) })}
                  className="w-full h-10 pl-3 pr-9 rounded-[8px] text-[14px] border appearance-none"
                  style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
                >
                  {months.map((name, m) => <option key={name} value={m + 1}>{name[0].toUpperCase() + name.slice(1)}</option>)}
                </select>
                <ChevronDown size={14} aria-hidden className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-3)' }} />
              </div>
            </div>
          </div>
          <LossGives model={model} ctx={ctx} result={result} />
        </>
      )}
    </div>
  );
}

/** What the lost client does, against the same model with the client (the levers as they are). */
function LossGives({ model, ctx, result }: { model: CompanyModel; ctx: CompanyContext; result: CompanyResult }) {
  const { t } = useFinance();
  const s = t.companyModel.scenarios;
  const { nf, amount } = useCompanyFormat();
  const withClient = useMemo(() => calcCompany(model, ctx, model.levers), [model, ctx]);
  const change = result.ebit - withClient.ebit;
  const num = (v: string): ReactNode => <GivesNum>{v}</GivesNum>;
  const pct = (v: number) => num(`${nf(v)} %`);
  const effect = change === 0 ? s.givesNone
    : change > 0 ? s.givesRise
      : model.groups.some((g) => onCommission(g) && g.count > 0) ? s.givesFallCommission : s.givesFall;
  return (
    <Gives>
      {t.companyModel.givesPrefix} {fill(s.gives, { from: pct(withClient.meanUtilizationPct), to: pct(result.meanUtilizationPct) })}{' '}
      {fill(effect, { amount: num(amount(Math.abs(change))) })}
    </Gives>
  );
}
