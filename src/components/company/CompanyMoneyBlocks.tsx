import type { ReactNode } from 'react';
import { useFinance } from '../../context/FinanceContext';
import type { CompanyContext, CompanyModel, CompanyResult } from '../../lib/company/companyCost';
import { costParts, RECIPIENTS, type CompanyFlow, type FlowPart, type RevenueEquation } from '../../lib/company/companyFlow';
import { HIRE_COST_ID } from '../../lib/company/companyHire';
import { corporateTaxPct } from '../../lib/norwegianCalendar';
import { useBlockNav, fill } from './companyBlockNav';
import { BlockChip } from './CompanyBlocks';
import { BarRow, FlexBar } from './companyPieces';
import { RECIPIENT_COLOR, useCompanyFormat } from './companyFormat';
import { SectionLabel } from '../ui/SectionLabel';

/**
 * The money views of the company model: the revenue as one line, every 100 kr
 * by who gets it, and the costs with what is left after them. All numbers come
 * from src/lib/company/companyFlow.ts.
 */

// ─── Start here ─────────────────────────────────────────────────────────

function Op({ children }: { children: ReactNode }) {
  return <span aria-hidden className="text-[18px] px-0.5 font-mono" style={{ color: 'var(--text-3)' }}>{children}</span>;
}

/** A factor of the equation: a button that opens the block where it is set. */
function Factor({ value, label, onClick, changeLabel }: { value: string; label: string; onClick: () => void; changeLabel: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${value} ${label}. ${changeLabel}`}
      title={changeLabel}
      className="inline-flex flex-col items-start rounded-[6px] border px-2.5 py-1.5 text-left hover:border-[var(--brass-dim)] focus-visible:outline-2 focus-visible:outline-[var(--brass)]"
      style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}
    >
      <span className="font-mono tabular-nums text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>{value}</span>
      <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{label}</span>
    </button>
  );
}

function Outcome({ value, label, color }: { value: string; label: string; color?: string }) {
  return (
    <span className="inline-flex flex-col items-start px-1 py-1.5">
      <span className="font-mono tabular-nums text-[15px] font-semibold" style={{ color: color ?? 'var(--text-1)' }}>{value}</span>
      <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{label}</span>
    </span>
  );
}

export function StartHere({ eq }: { eq: RevenueEquation }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const nav = useBlockNav();
  const f = useCompanyFormat();
  const go = (id: string, field?: string) => () => nav?.reveal(id, field);
  const change = (what: string) => c.startChange.replace('{what}', what);
  const extra = eq.otherBilling > 0 || eq.resale > 0;
  const row = 'flex flex-wrap items-center gap-1.5';
  return (
    <div className="space-y-3" data-testid="start-here">
      <div className={row}>
        <Factor value={f.short(eq.fte)} label={c.startFte} onClick={go('people')} changeLabel={change(c.startFte)} />
        <Op>×</Op>
        <Factor value={f.nf(eq.hoursEach)} label={c.startHours} onClick={go('hours')} changeLabel={change(c.startHours)} />
        <Op>×</Op>
        <Factor value={f.kr(eq.listRate)} label={c.startRate} onClick={go('people')} changeLabel={change(c.startRate)} />
        <Op>×</Op>
        <Factor value={`${f.nf(eq.realizationPct, 1)} %`} label={c.startReal} onClick={go('people')} changeLabel={change(c.startReal)} />
        <Op>=</Op>
        <Outcome value={f.mill(eq.fromConsultants)} label={extra ? c.startFromConsultants : c.startRevenue} />
      </div>
      {extra && (
        <div className={row}>
          <Outcome value={f.mill(eq.fromConsultants)} label={c.startFromConsultants} />
          {eq.otherBilling > 0 && <><Op>+</Op><Factor value={f.mill(eq.otherBilling)} label={c.startOther} onClick={go('people')} changeLabel={change(c.startOther)} /></>}
          {eq.resale > 0 && <><Op>+</Op><Factor value={f.mill(eq.resale)} label={c.startResale} onClick={go('costs', 'resale')} changeLabel={change(c.startResale)} /></>}
          <Op>=</Op>
          <Outcome value={f.mill(eq.revenue)} label={c.startRevenue} />
        </div>
      )}
      <div className={row}>
        <Outcome value={f.mill(eq.revenue)} label={c.startRevenue} />
        <Op>−</Op>
        <Factor value={f.mill(eq.costs)} label={c.startCosts} onClick={go('money')} changeLabel={change(c.startCosts)} />
        <Op>=</Op>
        <Outcome value={f.mill(eq.ebit)} label={c.startEbit} color={eq.ebit < 0 ? 'var(--negative)' : 'var(--positive)'} />
      </div>
      <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{c.startNote}</p>
    </div>
  );
}

// ─── Each 100 kr, by who gets it ────────────────────────────────────────

export function RecipientBar({ flow, ebit }: { flow: CompanyFlow; ebit: number }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  if (flow.loss) {
    return <p className="text-[12px]" style={{ color: 'var(--negative)' }}>{(ebit < 0 ? c.flowLoss : c.flowLossAfterInterest).replace('{v}', f.mill(Math.abs(ebit < 0 ? ebit : flow.byRecipient.kept)))}</p>;
  }
  const segs = RECIPIENTS.map((k) => ({
    key: k,
    label: c.recipients[k],
    value: flow.revenue > 0 ? Math.max(0, flow.byRecipient[k]) / flow.revenue * 100 : 0,
    color: RECIPIENT_COLOR[k],
    hint: c.recipientHints[k],
  }));
  return <FlexBar segs={segs} fmt={(v) => f.per100(v)} legendFmt={(v) => f.per100(v, 0)} />;
}

// ─── Where the costs go, and what is left ───────────────────────────────

export function CostsAndLeft({ model, ctx, r, flow, eq }: { model: CompanyModel; ctx: CompanyContext; r: CompanyResult; flow: CompanyFlow; eq: RevenueEquation }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const costs = costParts(flow);
  const left = flow.parts.filter((p) => !p.cost && p.value > 0);
  const max = Math.max(costs[0]?.value ?? 0, ...left.map((p) => p.value), 1);

  const sub = (p: FlowPart): string => {
    if (p.kind === 'line') {
      const l = r.lines.find((x) => `line-${x.id}` === p.key);
      if (!l || l.id === HIRE_COST_ID) return '';
      return l.per === 'head' ? c.lineHead.replace('{amount}', f.kr(l.amount)).replace('{heads}', f.short(r.heads))
        : l.per === 'pctOfSalary' ? c.linePct.replace('{amount}', f.nf(l.amount, 1))
          : c.lineCompany;
    }
    return c.partHints[p.kind]
      .replace('{pct}', f.short(p.kind === 'companyTax' ? corporateTaxPct(ctx.year) : model.payoutPct ?? 0));
  };
  const row = (p: FlowPart) => (
    <BarRow key={p.key} label={f.partLabel(p)} sub={sub(p)} value={p.value} max={max} color={RECIPIENT_COLOR[p.recipient]}
      valueText={f.mill(p.value)} share={c.ofRevenue.replace('{pct}', f.pct(p.value, r.revenue))} />
  );
  const costRecipients = RECIPIENTS.filter((k) => costs.some((p) => p.recipient === k));
  const shown = flow.owners.filter((o) => o.amount > 0);
  const ownersList = [
    ...shown.map((o) => `${o.name || '–'} ${f.mill(o.amount)}`),
    ...(flow.ownersUnlisted > 0 && flow.owners.length ? [c.leftOwnersUnlisted.replace('{v}', f.mill(flow.ownersUnlisted))] : []),
  ];

  return (
    <div>
      <p className="text-[12px] mb-3" style={{ color: 'var(--text-3)' }}>{c.costsLede}</p>
      <Legend keys={costRecipients} />
      <div className="mt-2" data-testid="costs-list">{costs.map(row)}</div>

      <div className="mt-6 pt-4 border-t" style={{ borderColor: 'var(--rule)' }}>
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <SectionLabel>{c.leftTitle}</SectionLabel>
          <BlockChip tone="warning">{c.estimateChip.replace('{year}', String(ctx.year))}</BlockChip>
        </div>
        {r.ebit > 0 ? (
          <>
            <p className="text-[13px] mb-2 leading-[1.6]" style={{ color: 'var(--text-2)' }}>
              {fill(c.leftLede, {
                costs: <b className="font-mono font-medium" style={{ color: 'var(--text-1)' }}>{f.mill(eq.costs)}</b>,
                revenue: <b className="font-mono font-medium" style={{ color: 'var(--text-1)' }}>{f.mill(r.revenue)}</b>,
                left: <b className="font-mono font-medium" style={{ color: 'var(--text-1)' }}>{f.mill(r.ebit)}</b>,
                pct: f.pct(r.ebit, r.revenue),
              })}
            </p>
            {flow.loss
              ? <p className="text-[12px]" style={{ color: 'var(--negative)' }}>{c.flowLossAfterInterest.replace('{v}', f.mill(Math.abs(r.afterTax)))}</p>
              : <div data-testid="left-list">{left.map(row)}</div>}
            {r.payout > 0 && ownersList.length > 0 && (
              <p className="mt-2 text-[12px]" style={{ color: 'var(--text-2)' }}>{c.leftOwners.replace('{payout}', f.mill(r.payout)).replace('{list}', ownersList.join(', '))}</p>
            )}
          </>
        ) : (
          <p className="text-[13px]" style={{ color: 'var(--negative)' }}>{c.leftNone.replace('{costs}', f.mill(eq.costs)).replace('{revenue}', f.mill(r.revenue))}</p>
        )}
        <p className="mt-2 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.leftEstimate.replace('{year}', String(ctx.year))}</p>
      </div>
    </div>
  );
}

/** The recipients' colours, for the lists and the flow. */
export function Legend({ keys }: { keys: readonly (typeof RECIPIENTS)[number][] }) {
  const { t } = useFinance();
  const c = t.companyModel;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]" style={{ color: 'var(--text-2)' }}>
      {keys.map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ background: RECIPIENT_COLOR[k] }} />
          {c.recipients[k]}
        </span>
      ))}
    </div>
  );
}
