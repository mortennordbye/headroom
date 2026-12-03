import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { Printer, Trash2 } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import type { CompanyContext, CompanyModel, CompanyResult, CompanySalaryTarget, YouEconomics } from '../lib/companyCost';
import { payComparison, type PaySide } from '../lib/companyFlow';
import { AddButton, FlexBar, IconButton, TextRow } from './companyPieces';
import { useCompanyFormat } from './companyFormat';
import { BlockChip } from './CompanyBlocks';
import { NumberRow } from './ui/NumberRow';
import { SegmentedControl } from './ui/SegmentedControl';
import { SectionLabel } from './ui/SectionLabel';
import { SummaryTile } from './ui/SummaryTile';
import { Button } from './ui/Button';

type View = 'prepare' | 'share';

/** The body class that limits printing to the shareable view (index.css). */
const PRINT_CLASS = 'print-company-pay';

/**
 * "Your pay next to what you bring in": what the client pays for you against
 * your pay today and at a target salary, what the change costs the company, and
 * where the salary sits. The shareable view shows only your own contract and
 * timesheet numbers and public market figures; the model's estimates (fair
 * salary, ceiling) are for preparing and stay out of it.
 */
export function CompanyPayBlock({ model, setModel, ctx, r, y, market }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  ctx: CompanyContext;
  r: CompanyResult;
  y: YouEconomics;
  market: { median: number | null; band: { low: number; high: number } | null };
}) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const [view, setView] = useState<View>('prepare');
  const p = useMemo(() => payComparison(model, ctx, r), [model, ctx, r]);
  const target = model.salaryTarget;
  const setTarget = (patch: Partial<CompanySalaryTarget>) =>
    setModel((m) => ({ ...m, salaryTarget: { gross: 0, ...m.salaryTarget, ...patch } }));
  const share = view === 'share';

  // Printing from the shareable view prints only that view.
  useEffect(() => {
    const done = () => document.body.classList.remove(PRINT_CLASS);
    window.addEventListener('afterprint', done);
    return () => { window.removeEventListener('afterprint', done); done(); };
  }, []);
  const print = () => { document.body.classList.add(PRINT_CLASS); window.print(); };

  const per100 = (s: PaySide) => f.nf(s.per100, 1);
  const bar = (s: PaySide) => [
    { key: 'pay', label: c.payBarPay, value: p.revenue > 0 ? Math.max(0, s.pay) / p.revenue * 100 : 0, color: 'var(--teal)', hint: c.payBarPayHint },
    { key: 'aga', label: c.payBarAga, value: p.revenue > 0 ? Math.max(0, s.aga) / p.revenue * 100 : 0, color: 'var(--rust)', hint: c.payBarAga },
    { key: 'left', label: c.payBarLeft, value: p.revenue > 0 ? Math.max(0, s.left) / p.revenue * 100 : 0, color: 'var(--forest-light)', hint: c.payBarLeftHint },
  ];
  const up = p.target && p.now.gross > 0 ? (p.target.gross / p.now.gross - 1) * 100 : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<View>
          ariaLabel={c.payView}
          value={view}
          onChange={setView}
          items={[{ value: 'prepare', label: c.payPrepare }, { value: 'share', label: c.payShare }]}
        />
        {share && <Button size="sm" variant="secondary" leadingIcon={<Printer />} onClick={print}>{c.payPrint}</Button>}
      </div>

      {!share && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5" data-testid="pay-inputs">
          <div data-guide-field="target">
            <NumberRow label={c.payTarget} value={target?.gross ? target.gross : null} suffix={t.common.krPerYear}
              onCommit={(v) => setTarget({ gross: Math.max(0, v) })}
              onBlank={() => setModel((m) => { const { salaryTarget: _t, ...rest } = m; return rest; })} />
          </div>
          <div>
            <NumberRow label={c.payMonths} value={target?.monthsOnAssignment ?? null}
              onCommit={(v) => setTarget({ monthsOnAssignment: Math.min(12, Math.max(0, v)) })}
              onBlank={() => setTarget({ monthsOnAssignment: undefined })} />
          </div>
          <div className="sm:col-span-2">
            <MarketFigures figures={target?.market ?? []} onChange={(market) => setTarget({ market })} />
          </div>
        </div>
      )}

      <div className={share ? 'company-pay-print space-y-6' : 'space-y-6'} data-testid={share ? 'pay-share' : 'pay-prepare'}>
        {share && <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{c.payShareNote}</p>}

        <section>
          <SectionLabel className="mb-2">{c.payBringTitle}</SectionLabel>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-mono font-semibold text-[28px] md:text-[34px] tabular-nums" style={{ color: 'var(--brass)' }}>{f.kr(p.revenue)}</span>
            <span className="text-[13px]" style={{ color: 'var(--text-2)' }}>
              {c.payBringText.replace('{rate}', f.kr(p.billedPerHour)).replace('{hours}', f.nf(p.hours))}
            </span>
          </div>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <SummaryTile label={c.paySalaryNow} value={f.kr(p.now.gross)} sub={c.payPer100.replace('{v}', per100(p.now))} />
            {p.target && (
              <SummaryTile label={c.payTargetTile} value={f.kr(p.target.gross)} color="var(--teal)"
                sub={c.payTargetSub.replace('{pct}', `${up >= 0 ? '+' : '−'}${f.nf(Math.abs(up), 1)} %`).replace('{v}', per100(p.target))} />
            )}
            {p.billedSoFar != null && (
              <SummaryTile label={c.paySoFar} value={f.kr(p.billedSoFar)}
                sub={c.paySoFarSub.replace('{months}', f.nf(target?.monthsOnAssignment ?? 0, 1).replace(/[,.]0$/, ''))} />
            )}
          </div>
          <div className="mt-4 space-y-3">
            <div>
              <div className="text-[12px] mb-1" style={{ color: 'var(--text-2)' }}>{c.payBarNow}</div>
              <FlexBar segs={bar(p.now)} fmt={(v) => `${f.nf(v, 1)} kr`} legendFmt={(v) => `${f.nf(v)} kr`} />
            </div>
            {p.target && (
              <div>
                <div className="text-[12px] mb-1" style={{ color: 'var(--text-2)' }}>{c.payBarTarget}</div>
                <FlexBar segs={bar(p.target)} fmt={(v) => `${f.nf(v, 1)} kr`} legendFmt={(v) => `${f.nf(v)} kr`} />
              </div>
            )}
          </div>
        </section>

        <section>
          <SectionLabel className="mb-2">{c.payCostTitle}</SectionLabel>
          {p.change ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="pay-change">
              <SummaryTile label={c.payDiff} value={f.signed(p.change.salary, f.kr)} sub={c.payDiffSub} />
              <SummaryTile label={c.payCostDiff} value={f.signed(p.change.cost, f.kr)} sub={c.payCostDiffSub} />
              <SummaryTile label={c.payHours} value={c.payHoursValue.replace('{h}', f.nf(p.change.hours))}
                sub={c.payHoursSub.replace('{w}', f.nf(p.change.weeks, 1))} />
              <SummaryTile label={c.payShareOf} value={`${f.nf(p.change.sharePct, 1)} %`} sub={c.payShareOfSub} />
            </div>
          ) : (
            <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{c.payNoTarget}</p>
          )}
        </section>

        <section>
          <SectionLabel className="mb-2">{c.payScaleTitle}</SectionLabel>
          <SalaryScale
            now={p.now.gross}
            target={p.target?.gross ?? null}
            market={market}
            extra={target?.market ?? []}
            estimates={share ? null : { fair: y.fairGross, ceiling: y.ceilingGross }}
          />
          <p className="mt-2 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
            {c.payScaleNote}{!share && <> {c.payScaleEstimates}</>}
          </p>
        </section>
      </div>
    </div>
  );
}

function MarketFigures({ figures, onChange }: { figures: Array<{ label: string; value: number }>; onChange: (v: Array<{ label: string; value: number }>) => void }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const set = (i: number, p: Partial<{ label: string; value: number }>) => onChange(figures.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div>
      <SectionLabel className="mb-2">{c.payMarketTitle}</SectionLabel>
      <div className="space-y-3">
        {figures.map((x, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[160px]"><TextRow label={c.payMarketLabel} value={x.label} onCommit={(v) => set(i, { label: v })} /></div>
            <div className="w-44"><NumberRow label={c.payMarketValue} value={x.value} onCommit={(v) => set(i, { value: Math.max(0, v) })} /></div>
            <IconButton label={c.remove} onClick={() => onChange(figures.filter((_, j) => j !== i))}><Trash2 /></IconButton>
          </div>
        ))}
      </div>
      <div className="mt-2"><AddButton onClick={() => onChange([...figures, { label: c.payNewMarket, value: 0 }])}>{c.payAddMarket}</AddButton></div>
    </div>
  );
}

interface Mark { key: string; value: number; label: string; color: string; strong?: boolean; estimate?: boolean }

/**
 * A salary axis with now, the target, SSB's median (with its middle half) and
 * your extra market figures; while preparing also the model's fair salary and
 * ceiling, marked as estimates. Labels that would overlap move up a row.
 */
function SalaryScale({ now, target, market, extra, estimates }: {
  now: number;
  target: number | null;
  market: { median: number | null; band: { low: number; high: number } | null };
  extra: Array<{ label: string; value: number }>;
  estimates: { fair: number | null; ceiling: number | null } | null;
}) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const k = (v: number) => `${f.nf(v / 1000)}k`;
  const marks: Mark[] = [
    { key: 'now', value: now, label: c.axisNow, color: 'var(--brass)', strong: true },
    ...(target ? [{ key: 'target', value: target, label: c.payScaleTarget, color: 'var(--teal)', strong: true }] : []),
    ...(market.median != null ? [{ key: 'market', value: market.median, label: c.axisMarket, color: 'var(--text-2)' }] : []),
    ...extra.filter((x) => x.value > 0).map((x, i) => ({ key: `extra-${i}`, value: x.value, label: x.label || '–', color: 'var(--text-2)' })),
    ...(estimates?.fair != null ? [{ key: 'fair', value: estimates.fair, label: c.axisFair, color: 'var(--forest-light)', estimate: true }] : []),
    ...(estimates?.ceiling != null ? [{ key: 'ceiling', value: estimates.ceiling, label: c.axisCeiling, color: 'var(--rust)', estimate: true }] : []),
  ].filter((m) => m.value > 0);
  const values = [...marks.map((m) => m.value), ...(market.band ? [market.band.low, market.band.high] : [])];
  const lo0 = Math.min(...values);
  const hi0 = Math.max(...values);
  const pad = Math.max(50_000, (hi0 - lo0) * 0.15);
  const lo = Math.max(0, Math.floor((lo0 - pad) / 50_000) * 50_000);
  const hi = Math.ceil((hi0 + pad) / 50_000) * 50_000;
  const x = (v: number) => (hi > lo ? (v - lo) / (hi - lo) * 100 : 50);
  // Rows: a label takes about 1 % per 1.6 characters of a 640 px wide axis.
  const sorted = [...marks].sort((a, b) => a.value - b.value);
  const ends: number[] = [];
  const row = new Map<string, number>();
  for (const m of sorted) {
    const text = `${m.label} ${k(m.value)}`;
    const w = text.length * 1.15 + 3;
    const start = x(m.value) - w / 2;
    let r = 0;
    while (ends[r] != null && ends[r] > start) r++;
    ends[r] = start + w;
    row.set(m.key, r);
  }
  const rows = Math.max(1, ends.length);
  const axisTop = rows * 20 + 12;
  const aria = c.payScaleAria.replace('{list}', sorted.map((m) => `${m.label} ${f.kr(m.value)}`).join(', '));
  return (
    <div className="relative mx-2" style={{ height: axisTop + 34 }} role="img" aria-label={aria} data-testid="pay-scale">
      <div className="absolute left-0 right-0 h-[4px] rounded-full" style={{ top: axisTop, background: 'var(--rule)' }} />
      {market.band && (
        <div className="absolute h-[4px] rounded-full" style={{ top: axisTop, left: `${x(market.band.low)}%`, width: `${x(market.band.high) - x(market.band.low)}%`, background: 'var(--text-3)', opacity: 0.6 }} />
      )}
      {target && target !== now && (
        <div className="absolute h-[4px] rounded-full" style={{ top: axisTop, left: `${x(Math.min(now, target))}%`, width: `${Math.abs(x(target) - x(now))}%`, background: 'var(--teal)' }} />
      )}
      {sorted.map((m) => {
        const r = row.get(m.key) ?? 0;
        const top = axisTop - 18 - r * 20;
        return (
          <div key={m.key}>
            <div className="absolute w-0 -translate-x-1/2" style={{ left: `${x(m.value)}%`, top: top + 14, height: axisTop - top - 12, borderLeft: `${m.estimate ? '1.5px dashed' : '1.5px solid'} ${m.color}` }} />
            <div data-testid={`pay-mark-${m.key}`} className="absolute -translate-x-1/2 whitespace-nowrap text-[12px] flex items-center gap-1" style={{ left: `${Math.min(92, Math.max(8, x(m.value)))}%`, top, color: m.color, fontWeight: m.strong ? 600 : 400 }}>
              {m.label} {k(m.value)}{m.estimate && <BlockChip>◌</BlockChip>}
            </div>
          </div>
        );
      })}
      <div className="absolute left-0 text-[11px] font-mono" style={{ top: axisTop + 10, color: 'var(--text-3)' }}>{c.millions.replace('{v}', f.nf(lo / 1e6, 2))}</div>
      <div className="absolute right-0 text-[11px] font-mono" style={{ top: axisTop + 10, color: 'var(--text-3)' }}>{c.millions.replace('{v}', f.nf(hi / 1e6, 2))}</div>
    </div>
  );
}
