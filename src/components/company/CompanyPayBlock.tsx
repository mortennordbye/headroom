import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { Printer, Trash2 } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { MAX_MARKET_FIGURES, type CompanyModel, type CompanySalaryTarget, type YouEconomics } from '../../lib/company/companyCost';
import type { PayComparison, PaySide } from '../../lib/company/companyFlow';
import { salaryAxis } from '../../lib/salaryAxis';
import { AddButton, FlexBar, IconButton, TextRow } from './companyPieces';
import { useCompanyFormat } from './companyFormat';
import { BlockChip } from './CompanyBlocks';
import { WhatIfNotHere } from './CompanyScenarioStrip';
import { NumberRow } from '../ui/NumberRow';
import { SegmentedControl } from '../ui/SegmentedControl';
import { SectionLabel } from '../ui/SectionLabel';
import { SummaryTile } from '../ui/SummaryTile';
import { Button } from '../ui/Button';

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
export function CompanyPayBlock({ model, setModel, p, y, market, year }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  /** payComparison, from the panel. */
  p: PayComparison;
  /** youEconomics today, from the panel. */
  y: YouEconomics;
  market: { median: number | null; band: { low: number; high: number } | null };
  /** The model year. */
  year: number;
}) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const [view, setView] = useState<View>('prepare');
  const target = model.salaryTarget;
  const setTarget = (patch: Partial<CompanySalaryTarget>) =>
    setModel((m) => ({ ...m, salaryTarget: { gross: 0, ...m.salaryTarget, ...patch } }));
  // Clearing the target salary keeps the months and market figures; the target goes when nothing is left in it.
  const clearTargetGross = () => setModel((m) => {
    const { salaryTarget: st, ...rest } = m;
    if (!st) return m;
    return st.monthsOnAssignment == null && !st.market?.length ? rest : { ...rest, salaryTarget: { ...st, gross: 0 } };
  });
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
    // The bar draws only parts above 0; a negative left shows in the legend.
    { key: 'pay', label: c.payBarPay, value: s.split.pay, color: 'var(--teal)', hint: c.payBarPayHint },
    { key: 'aga', label: c.payBarAga, value: s.split.aga, color: 'var(--rust)', hint: c.payBarAga },
    { key: 'left', label: c.payBarLeft, value: s.split.left, color: 'var(--forest-light)', hint: c.payBarLeftHint },
  ];
  const up = p.change?.salaryPct ?? 0;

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

      {/* Not in the view you show to others. */}
      {!share && <WhatIfNotHere model={model} year={year} />}
      {!share && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5" data-testid="pay-inputs">
          <div data-guide-field="target">
            <NumberRow label={c.payTarget} value={target?.gross ? target.gross : null} suffix={t.common.krPerYear}
              onCommit={(v) => setTarget({ gross: Math.max(0, v) })}
              onBlank={clearTargetGross} />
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
              <SummaryTile label={c.payTargetTile} value={f.kr(p.target.gross)} color="var(--violet)"
                sub={c.payTargetSub.replace('{pct}', `${up >= 0 ? '+' : '−'}${f.nf(Math.abs(up), 1)} %`).replace('{v}', per100(p.target))} />
            )}
            {p.billedSoFar != null && (
              <SummaryTile label={c.paySoFar} value={f.kr(p.billedSoFar)}
                sub={c.paySoFarSub.replace('{months}', f.short(target?.monthsOnAssignment ?? 0))} />
            )}
          </div>
          <div className="mt-4 space-y-3">
            <div>
              <div className="text-[12px] mb-1" style={{ color: 'var(--text-2)' }}>{c.payBarNow}</div>
              <FlexBar segs={bar(p.now)} fmt={(v) => f.per100(v)} legendFmt={(v) => f.per100(v, 0)} />
            </div>
            {p.target && (
              <div>
                <div className="text-[12px] mb-1" style={{ color: 'var(--text-2)' }}>{c.payBarTarget}</div>
                <FlexBar segs={bar(p.target)} fmt={(v) => f.per100(v)} legendFmt={(v) => f.per100(v, 0)} />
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
      {figures.length < MAX_MARKET_FIGURES && <div className="mt-2"><AddButton onClick={() => onChange([...figures, { label: c.payNewMarket, value: 0 }])}>{c.payAddMarket}</AddButton></div>}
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
  const marks: Mark[] = [
    { key: 'now', value: now, label: c.axisNow, color: 'var(--brass)', strong: true },
    ...(target ? [{ key: 'target', value: target, label: c.payScaleTarget, color: 'var(--violet)', strong: true }] : []),
    ...(market.median != null ? [{ key: 'market', value: market.median, label: c.axisMarket, color: 'var(--text-2)' }] : []),
    ...extra.filter((x) => x.value > 0).map((x, i) => ({ key: `extra-${i}`, value: x.value, label: x.label || '–', color: 'var(--text-2)' })),
    ...(estimates?.fair != null ? [{ key: 'fair', value: estimates.fair, label: c.axisFair, color: 'var(--forest-light)', estimate: true }] : []),
    ...(estimates?.ceiling != null ? [{ key: 'ceiling', value: estimates.ceiling, label: c.axisCeiling, color: 'var(--negative)', estimate: true }] : []),
  ].filter((m) => m.value > 0);
  // Nothing to place: no salary on the salary page, no target and no market figure.
  if (!marks.length) return null;
  const { lo, hi, x } = salaryAxis([...marks.map((m) => m.value), market.band?.low, market.band?.high]);
  // Rows: a label takes about 1 % per 1.6 characters of a 640 px wide axis.
  const sorted = [...marks].sort((a, b) => a.value - b.value);
  const ends: number[] = [];
  const row = new Map<string, number>();
  for (const m of sorted) {
    const text = `${m.label} ${f.k(m.value)}`;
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
        <div className="absolute h-[4px] rounded-full" style={{ top: axisTop, left: `${x(market.band.low)}%`, width: `${x(market.band.high) - x(market.band.low)}%`, background: 'var(--chart-6)', opacity: 0.6 }} />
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
              {m.label} {f.k(m.value)}{m.estimate && <BlockChip>◌</BlockChip>}
            </div>
          </div>
        );
      })}
      <div className="absolute left-0 text-[11px] font-mono" style={{ top: axisTop + 10, color: 'var(--text-3)' }}>{f.mill(lo, 2)}</div>
      <div className="absolute right-0 text-[11px] font-mono" style={{ top: axisTop + 10, color: 'var(--text-3)' }}>{f.mill(hi, 2)}</div>
    </div>
  );
}
