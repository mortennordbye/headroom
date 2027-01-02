import { useState, type Dispatch, type SetStateAction } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { MAX_OWNERS, type CompanyContext, type CompanyModel, type CompanyOwner, type CompanyResult } from '../../lib/company/companyCost';
import { filedTax } from '../../lib/company/companyAccounts';
import { ownersPctTotal, type CompanyFlow } from '../../lib/company/companyFlow';
import { corporateTaxPct, dividendUpwardFactor } from '../../lib/norwegianCalendar';
import { AddButton, Badge, IconButton, Row, TextRow } from './companyPieces';
import { useCompanyFormat } from './companyFormat';
import { NumberRow } from '../ui/NumberRow';
import { SegmentedControl } from '../ui/SegmentedControl';
import { SectionLabel } from '../ui/SectionLabel';
import { Button } from '../ui/Button';

/**
 * "The company and its owners": net finance, the payout share, who owns the
 * company (and what else a company owner holds), the walk from the operating
 * result to the owners, and the dividend per owner. Numbers from
 * calcCompany / companyFlow.
 */
export function CompanyOwners({ model, setModel, ctx, r, flow }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  ctx: CompanyContext;
  r: CompanyResult;
  flow: CompanyFlow;
}) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const owners = model.owners ?? [];
  const acc = model.accounts;
  const payoutPct = model.payoutPct ?? 0;

  return (
    <div className="space-y-6">
      <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{c.ownersIntro}</p>
      {acc && (acc.hasParent || acc.inGroup) && owners.length === 0 && (
        <p className="text-[12px] rounded-[6px] px-3 py-2" style={{ background: 'var(--warning-bg)', color: 'var(--brass)' }}>
          {c.ownersParentHint.replace('{name}', acc.name || c.thisCompany)}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <div>
          <NumberRow label={c.financeNet} value={model.financeNet ?? 0} suffix={c.unitPerCompany}
            onCommit={(v) => setModel((m) => (Math.max(0, v) === (m.financeNet ?? 0) ? m : { ...m, financeNet: Math.max(0, v) }))} />
          <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.financeNetHint}</p>
        </div>
        <div data-guide-field="payout">
          <NumberRow label={c.payoutPct} value={payoutPct} suffix={c.payoutPctUnit}
            onCommit={(v) => setModel((m) => { const p = Math.min(100, Math.max(0, v)); return p === (m.payoutPct ?? 0) ? m : { ...m, payoutPct: p }; })} />
        </div>
      </div>

      <OwnersEditor model={model} setModel={setModel} />

      {owners.length > 0 && <OwnerTree owners={owners} thisName={acc?.name || c.thisCompany} />}

      <Walk model={model} ctx={ctx} r={r} />

      {owners.length > 0 && (
        <div>
          <SectionLabel className="mb-2">{c.dividendTitle}</SectionLabel>
          {flow.owners.map((o, i) => (
            <Row
              key={i}
              label={`${o.name || '–'} · ${f.short(o.pct)} %`}
              sub={o.afterTax != null && o.amount > 0
                ? c.dividendAfterTax.replace('{v}', f.kr(o.afterTax)).replace('{pct}', f.nf(flow.personalDividendTaxPct, 2))
                : undefined}
              value={f.kr(o.amount)}
            />
          ))}
          {flow.ownersUnlisted > 0 && <Row label={c.flowUnlisted} value={f.kr(flow.ownersUnlisted)} muted />}
        </div>
      )}

      <div className="space-y-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
        <p>{c.ownersTaxNote
          .replace('{pct}', f.nf(flow.personalDividendTaxPct, 2))
          .replace('{year}', String(ctx.year))
          .replace('{rate}', f.short(corporateTaxPct(ctx.year)))
          .replace('{factor}', f.nf(dividendUpwardFactor(ctx.year), 2))}</p>
        <p>{c.ownersPrivacy}</p>
      </div>
    </div>
  );
}

/** From the operating result to the owners, with the filed figures beside the model when Brønnøysund has them. */
function Walk({ model, ctx, r }: { model: CompanyModel; ctx: CompanyContext; r: CompanyResult }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const acc = model.accounts;
  const filed = acc && acc.currency === 'NOK' && (acc.resultBeforeTax != null || acc.annualResult != null) ? acc : null;
  const tax = filed ? filedTax(filed) : null;
  const minus = (v: number) => `${v < 0 ? '+' : '−'} ${f.kr(Math.abs(v))}`;
  const rows: Array<{ label: string; model: string; filed?: string; strong?: boolean; color?: string }> = [
    { label: c.walkEbit, model: f.kr(r.ebit), filed: filed ? f.kr(filed.operatingResult) : undefined },
    { label: c.walkInterest, model: minus(r.interest), filed: filed?.netFinance != null ? minus(-filed.netFinance) : '–' },
    { label: c.walkPretax, model: f.kr(r.pretax), filed: filed?.resultBeforeTax != null ? f.kr(filed.resultBeforeTax) : '–', strong: true },
    {
      label: c.walkTax.replace('{pct}', String(corporateTaxPct(ctx.year))),
      model: minus(r.tax),
      filed: tax != null ? minus(tax) : '–',
    },
    { label: c.walkAfterTax, model: f.kr(r.afterTax), filed: filed?.annualResult != null ? f.kr(filed.annualResult) : '–', strong: true },
    { label: c.walkPayout.replace('{pct}', f.short(model.payoutPct ?? 0)), model: minus(r.payout), filed: '–' },
    { label: c.walkKept, model: f.kr(r.kept), filed: '–', strong: true, color: r.kept < 0 ? 'var(--negative)' : 'var(--positive)' },
  ];
  const cols = filed ? 'grid-cols-[minmax(0,1fr)_auto_auto]' : 'grid-cols-[minmax(0,1fr)_auto]';
  return (
    <div>
      <SectionLabel className="mb-2">{c.walkTitle}</SectionLabel>
      <div className={`grid ${cols} gap-x-6 text-[13px]`} data-testid="owners-walk">
        {filed && (
          <>
            <span />
            <span className="text-right text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{c.walkModel.replace('{year}', String(ctx.year))}</span>
            <span className="text-right text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{c.walkFiled.replace('{year}', String(filed.year))}</span>
          </>
        )}
        {rows.map((x) => (
          <div key={x.label} className="contents">
            <span className={`py-2 border-t ${x.strong ? 'font-semibold' : ''}`} style={{ borderColor: 'var(--border)', color: x.strong ? 'var(--text-1)' : 'var(--text-2)' }}>{x.label}</span>
            <span className={`py-2 border-t text-right font-mono tabular-nums ${x.strong ? 'font-semibold' : ''}`} style={{ borderColor: 'var(--border)', color: x.color ?? 'var(--text-1)' }}>{x.model}</span>
            {filed && <span className="py-2 border-t text-right font-mono tabular-nums" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>{x.filed}</span>}
          </div>
        ))}
      </div>
      {filed && (
        <p className="mt-2 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
          {c.walkFiledNote.replace('{year}', String(filed.year))}
          {filed.equity != null && <> {c.walkEquity.replace('{year}', String(filed.year)).replace('{v}', f.kr(filed.equity))}</>}
        </p>
      )}
    </div>
  );
}

function OwnersEditor({ model, setModel }: { model: CompanyModel; setModel: Dispatch<SetStateAction<CompanyModel>> }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const owners = model.owners ?? [];
  const total = ownersPctTotal(model);
  const [editing, setEditing] = useState<number | null>(null);
  const patch = (i: number, p: Partial<CompanyOwner>) =>
    setModel((m) => ({ ...m, owners: (m.owners ?? []).map((o, j) => (j === i ? { ...o, ...p } : o)) }));
  const remove = (i: number) => { setModel((m) => ({ ...m, owners: (m.owners ?? []).filter((_, j) => j !== i) })); setEditing(null); };
  const add = () => {
    setModel((m) => ({ ...m, owners: [...(m.owners ?? []), { name: c.newOwner, pct: 0, kind: 'company' }] }));
    setEditing(owners.length);
  };

  return (
    <div className="space-y-2.5" data-testid="owners-editor">
      {owners.map((o, i) => (
        <div key={i} className="rounded-[8px] px-3.5 py-3" style={{ background: 'var(--surface-2)' }}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex flex-wrap items-center gap-1.5">
              <span className="text-[13px] font-semibold [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>{o.name || '–'}</span>
              <Badge>{o.kind === 'person' ? c.ownerPerson : c.ownerCompany}</Badge>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-[13px] font-mono tabular-nums mr-1" style={{ color: 'var(--text-1)' }}>{f.short(o.pct)} %</span>
              <IconButton label={editing === i ? c.done : c.edit} onClick={() => setEditing(editing === i ? null : i)}><Pencil /></IconButton>
            </div>
          </div>
          {(o.holdings ?? []).length > 0 && editing !== i && (
            <div className="mt-1 text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>
              {(o.holdings ?? []).map((h) => `${h.name || '–'} ${f.short(h.pct)} %`).join(' · ')}
            </div>
          )}
          {editing === i && (
            <div className="mt-3 space-y-4">
              <TextRow label={c.ownerName} value={o.name} onCommit={(v) => patch(i, { name: v })} />
              <div className="flex flex-wrap items-end gap-4">
                <div className="w-40"><NumberRow label={c.ownerPct} value={o.pct} onCommit={(v) => patch(i, { pct: Math.min(100, Math.max(0, v)) })} /></div>
                <SegmentedControl<CompanyOwner['kind']>
                  ariaLabel={c.ownerKind}
                  value={o.kind}
                  onChange={(kind) => patch(i, kind === 'person' ? { kind, holdings: undefined } : { kind })}
                  items={[{ value: 'company', label: c.ownerCompany }, { value: 'person', label: c.ownerPerson }]}
                />
              </div>
              {o.kind === 'company' && <HoldingsEditor holdings={o.holdings ?? []} onChange={(holdings) => patch(i, { holdings })} />}
              <div className="flex justify-between gap-2">
                <Button size="sm" variant="danger" leadingIcon={<Trash2 />} onClick={() => remove(i)}>{c.remove}</Button>
                <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>{c.done}</Button>
              </div>
            </div>
          )}
        </div>
      ))}
      {total > 100 && (
        <p className="text-[12px] rounded-[6px] px-3 py-2" style={{ background: 'var(--warning-bg)', color: 'var(--brass)' }} role="status" data-testid="owners-over-100">
          {c.ownersOver100.replace('{pct}', f.short(total))}
        </p>
      )}
      {owners.length < MAX_OWNERS && <div className="py-1"><AddButton onClick={add}>{c.addOwner}</AddButton></div>}
    </div>
  );
}

function HoldingsEditor({ holdings, onChange }: { holdings: Array<{ name: string; pct: number }>; onChange: (h: Array<{ name: string; pct: number }>) => void }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const set = (i: number, p: Partial<{ name: string; pct: number }>) => onChange(holdings.map((h, j) => (j === i ? { ...h, ...p } : h)));
  return (
    <div>
      <SectionLabel className="mb-2">{c.ownerHoldings}</SectionLabel>
      <div className="space-y-3">
        {holdings.map((h, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[160px]"><TextRow label={c.ownerHoldingName} value={h.name} onCommit={(v) => set(i, { name: v })} /></div>
            <div className="w-32"><NumberRow label={c.ownerPct} value={h.pct} onCommit={(v) => set(i, { pct: Math.min(100, Math.max(0, v)) })} /></div>
            <IconButton label={c.remove} onClick={() => onChange(holdings.filter((_, j) => j !== i))}><Trash2 /></IconButton>
          </div>
        ))}
      </div>
      {holdings.length < MAX_OWNERS && <div className="mt-2"><AddButton onClick={() => onChange([...holdings, { name: '', pct: 100 }])}>{c.addHolding}</AddButton></div>}
    </div>
  );
}

/** The owner tree's width, and the narrowest a box gets: with more boxes the tree widens and scrolls. */
const TREE_W = 720;
const MIN_BOX_W = 64;

/** Owners on top, this company and the owners' other companies below, with the shares on the lines. */
function OwnerTree({ owners, thisName }: { owners: CompanyOwner[]; thisName: string }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const BOX_H = 44;
  const companies = [
    { name: thisName, self: true, from: owners.map((o, i) => ({ owner: i, pct: o.pct })) },
    ...owners.flatMap((o, i) => (o.holdings ?? []).map((h) => ({ name: h.name, self: false, from: [{ owner: i, pct: h.pct }] }))),
  ];
  // Many boxes widen the tree instead of shrinking the boxes below MIN_BOX_W.
  const W = Math.max(TREE_W, Math.max(owners.length, companies.length) * (MIN_BOX_W + 16));
  const wide = W > TREE_W;
  const slot = (n: number, i: number) => W / n * (i + 0.5);
  const boxW = (n: number) => Math.min(200, W / n - 16);
  const short = (s: string, w: number) => { const max = Math.max(4, Math.floor(w / 7)); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
  const pctText = (v: number) => `${f.short(v)} %`;
  const oy = 4;
  const cy = 130;
  const ow = boxW(owners.length);
  const cw = boxW(companies.length);
  const aria = c.treeAria.replace('{list}', owners.map((o) => `${o.name || '–'} ${pctText(o.pct)}`).join(', '));
  return (
    <div>
      <SectionLabel className="mb-2">{c.treeTitle}</SectionLabel>
      <div className={wide ? 'overflow-x-auto' : undefined}>
        <svg viewBox={`0 0 ${W} ${cy + BOX_H + 4}`} width={wide ? W : undefined} className={wide ? 'h-auto' : 'w-full h-auto max-w-[720px]'} role="img" aria-label={aria} data-testid="owner-tree">
          {companies.flatMap((co, ci) => co.from.map((e) => {
            const x1 = slot(owners.length, e.owner);
            const x2 = slot(companies.length, ci);
            const y1 = oy + BOX_H;
            const y2 = cy;
            const mid = (y1 + y2) / 2;
            return (
              <g key={`${ci}-${e.owner}`}>
                <path d={`M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`} fill="none" style={{ stroke: 'var(--border)' }} strokeWidth={1.5} />
                <text x={x1 + (x2 - x1) * 0.8} y={y2 - 10} textAnchor="middle" fontSize={11} style={{ fill: 'var(--text-2)', paintOrder: 'stroke', stroke: 'var(--bg-2)', strokeWidth: 4 }}>{pctText(e.pct)}</text>
              </g>
            );
          }))}
          {owners.map((o, i) => (
            <g key={`o-${i}`}>
              <rect x={slot(owners.length, i) - ow / 2} y={oy} width={ow} height={BOX_H} rx={6} style={{ fill: 'var(--surface-2)', stroke: o.kind === 'person' ? 'var(--brass-dim)' : 'var(--border)' }} />
              <text x={slot(owners.length, i)} y={oy + 19} textAnchor="middle" fontSize={12} fontWeight={600} style={{ fill: 'var(--text-1)' }}>{short(o.name || '–', ow)}</text>
              <text x={slot(owners.length, i)} y={oy + 34} textAnchor="middle" fontSize={10} style={{ fill: 'var(--text-3)' }}>{o.kind === 'person' ? c.ownerPerson : c.ownerCompany}</text>
            </g>
          ))}
          {companies.map((co, i) => (
            <g key={`c-${i}`}>
              <rect x={slot(companies.length, i) - cw / 2} y={cy} width={cw} height={BOX_H} rx={6}
                style={{ fill: co.self ? 'var(--accent-bg)' : 'var(--surface-2)', stroke: co.self ? 'var(--accent)' : 'var(--border)' }} />
              <text x={slot(companies.length, i)} y={cy + 27} textAnchor="middle" fontSize={12} fontWeight={co.self ? 600 : 400} style={{ fill: 'var(--text-1)' }}>{short(co.name || '–', cw)}</text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
