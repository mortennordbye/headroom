import { useMemo, useState } from 'react';
import type { DailyTransaction } from '../context/FinanceContext';
import { useFinance } from '../context/FinanceContext';
import type { PayslipReimbursement } from '../lib/payslip/types';
import { isOutlay } from '../lib/segments';
import { shareClaim } from '../lib/outlays';
import { txDisplayName } from '../lib/labelRules';
import { normalizeMatchText } from '../lib/text';
import { shortDayLabel } from '../lib/date';
import { Button } from './ui/Button';

const ore = (kr: number) => (Number.isFinite(kr) ? Math.round(kr * 100) : 0);

// The purchases one payslip reimbursement line can be linked to
// (outlayLinkCandidates): open outlays first, then other money out, each
// newest first, with the kroner the line can pay back on each (`amountOf`). The
// user ticks the rows that make up the claim; the sum line turns green when they
// add up to the line exactly. When the line pays less, the rest stays open on
// the largest row (shareClaim). `suggested` is ticked from the start, without
// being a link. Confirming with no rows ticked removes an existing link.
export function OutlayLinkPicker({ line, candidates, amountOf, initial, suggested, onConfirm }: {
  line: PayslipReimbursement;
  candidates: DailyTransaction[];
  amountOf: (tx: DailyTransaction) => number;
  initial: string[];
  suggested?: string;
  onConfirm: (ids: string[]) => void;
}) {
  const { t, labelRules, formatCurrency } = useFinance();
  const b = t.budgetPage;
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initial.length || !suggested ? initial : [suggested]));
  const [query, setQuery] = useState('');

  const thisYear = new Date().getFullYear();
  const q = normalizeMatchText(query);
  const qAmount = query.replace(/\s/g, '').replace(',', '.');
  const shown = useMemo(() => candidates.filter((tx) => {
    if (picked.has(tx.id) || !q) return true;
    if (normalizeMatchText(`${txDisplayName(tx, labelRules)} ${tx.merchant ?? ''} ${tx.description ?? ''}`).includes(q)) return true;
    return /\d/.test(qAmount) && amountOf(tx).toFixed(2).includes(qAmount);
  }), [candidates, picked, q, qAmount, labelRules, amountOf]);
  const outlays = shown.filter(isOutlay);
  const others = shown.filter((tx) => !isOutlay(tx));

  const sum = candidates.reduce((acc, tx) => (picked.has(tx.id) ? acc + ore(amountOf(tx)) : acc), 0);
  const exact = sum === ore(line.amount);
  const tooSmall = shareClaim(candidates.filter((tx) => picked.has(tx.id)).map(amountOf), line.amount) === null;
  const toggle = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const group = (label: string, rows: DailyTransaction[]) => rows.length > 0 && (
    <>
      <div className="text-[10.5px] uppercase tracking-[0.1em] mt-2 mb-0.5" style={{ color: 'var(--text-3)' }}>{label}</div>
      <ul className="flex flex-col">
        {rows.map((tx) => (
          <li key={tx.id}>
            <label className="flex items-center gap-2 py-1 text-[12.5px] cursor-pointer">
              <input
                type="checkbox"
                checked={picked.has(tx.id)}
                onChange={() => toggle(tx.id)}
                className="w-3.5 h-3.5 shrink-0 accent-[var(--forest)]"
              />
              <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-3)' }}>{shortDayLabel(tx.date, thisYear)}</span>
              <span className="truncate" style={{ color: 'var(--text-1)' }}>{txDisplayName(tx, labelRules)}</span>
              <span className="ml-auto font-mono tabular-nums shrink-0" style={{ color: 'var(--text-1)' }}>{formatCurrency(amountOf(tx))}</span>
            </label>
          </li>
        ))}
      </ul>
    </>
  );

  const ids = candidates.filter((tx) => picked.has(tx.id)).map((tx) => tx.id);
  return (
    <div className="rounded-[6px] border border-[var(--border)] p-2.5" style={{ background: 'var(--bg)' }}>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={b.outlayLinkSearch}
        aria-label={b.outlayLinkSearch}
        className="w-full h-8 px-2 rounded-[6px] text-[12px] bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)]"
      />
      <div className="flex justify-between gap-3 text-[12px] mt-2 mb-1" aria-live="polite">
        <span style={{ color: 'var(--text-2)' }}>{b.outlayLinkPicked}</span>
        <span className="font-mono tabular-nums text-right" style={{ color: exact ? 'var(--positive)' : 'var(--warning)' }}>
          {b.outlayLinkOf.replace('{picked}', formatCurrency(sum / 100)).replace('{total}', formatCurrency(line.amount))}
          {!exact && ids.length > 0 && ` · ${(sum > ore(line.amount) && !tooSmall ? b.outlayLinkRest : b.outlayLinkDiff).replace('{amount}', formatCurrency(Math.abs(ore(line.amount) - sum) / 100))}`}
        </span>
      </div>
      {tooSmall && <p className="text-[12px] mb-1" style={{ color: 'var(--warning)' }}>{b.outlayLinkTooSmall}</p>}
      <div className="max-h-[260px] overflow-y-auto -mx-1 px-1">
        {group(b.outlayLinkOpenGroup, outlays)}
        {group(b.outlayLinkOtherGroup, others)}
        {shown.length === 0 && <p className="text-[12px] py-2" style={{ color: 'var(--text-3)' }}>{b.outlayLinkNone}</p>}
      </div>
      <div className="mt-2">
        <Button
          size="sm"
          variant="primary"
          disabled={tooSmall || (ids.length === 0 && initial.length === 0)}
          onClick={() => onConfirm(ids)}
        >
          {ids.length === 0 && initial.length > 0 ? b.outlayLinkRemove : b.outlayLinkConfirm.replace('{n}', String(ids.length))}
        </Button>
      </div>
    </div>
  );
}
