import { useMemo, useState } from 'react';
import { PieChart } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { Card } from '../ui/Card';
import { SectionLabel } from '../ui/SectionLabel';
import { SegmentedControl } from '../ui/SegmentedControl';
import { accountLabel, allocationByKind, holdingsFor, shareOf, type HoldingKind } from '../../lib/holdings/model';
import { HoldingIcon } from './HoldingIcon';
import { KIND_COLOR, SPLIT_COLORS } from './kindStyle';

type By = 'type' | 'account' | 'position';

interface Row { key: string; label: string; value: number; share: number; color: string; kind?: HoldingKind }

/** The split of the imported portfolio by type, account or position. Hidden until a portfolio import. */
export default function HoldingsAllocationCard() {
  const { t, holdings, formatCurrencyShort } = useFinance();
  const a = t.holdings.allocation;
  const [by, setBy] = useState<By>('type');

  const items = useMemo(() => holdingsFor(holdings, 'portfolio'), [holdings]);

  const rows = useMemo<Row[]>(() => {
    const nameOf = (name: string, kind: HoldingKind) => (kind === 'cash' ? t.holdings.kinds.cash : name || t.holdings.kindSingular[kind]);
    if (by === 'type') {
      return allocationByKind(items.map(i => i.holding))
        .map(r => ({ key: r.kind, label: t.holdings.kinds[r.kind], value: r.value, share: r.share, color: KIND_COLOR[r.kind], kind: r.kind }));
    }
    if (by === 'account') {
      const sums = new Map<string, { label: string; value: number }>();
      for (const { account, holding } of items) {
        const cur = sums.get(account.id) ?? { label: accountLabel(account, t.holdings.modal.accountFallback), value: 0 };
        cur.value += holding.value;
        sums.set(account.id, cur);
      }
      return shareOf([...sums.entries()].map(([key, v]) => ({ key, ...v })))
        .map((r, i) => ({ ...r, color: SPLIT_COLORS[i % SPLIT_COLORS.length] }));
    }
    return shareOf(items.map(({ account, holding }, i) => ({
      key: `${account.id}-${i}`, label: nameOf(holding.name, holding.kind), value: holding.value, kind: holding.kind,
    }))).map(r => ({ ...r, color: KIND_COLOR[r.kind ?? 'other'] }));
  }, [by, items, t]);

  const notes = useMemo(() => {
    const total = items.reduce((s, i) => s + Math.max(0, i.holding.value), 0);
    const stocks = items.filter(i => i.holding.kind === 'stock').sort((x, y) => y.holding.value - x.holding.value);
    const out: string[] = [];
    if (stocks.length > 0 && total > 0) {
      out.push(a.largestStock
        .replace('{name}', stocks[0].holding.name)
        .replace('{pct}', `${Math.round((stocks[0].holding.value / total) * 100)} %`));
    }
    const currencies = [...new Set(items.map(i => i.holding.currency).filter((c): c is string => !!c))];
    if (currencies.length > 0) out.push(a.currencies.replace('{list}', currencies.join(', ')));
    return out.join(' ');
  }, [items, a]);

  if (rows.length === 0) return null;

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-5">
      <div className="flex items-center justify-between gap-2 pb-4 border-b border-[var(--border)] flex-wrap">
        <div className="flex items-center gap-2">
          <PieChart size={14} strokeWidth={2} className="text-[var(--text-2)]" />
          <SectionLabel>{a.title}</SectionLabel>
        </div>
        <SegmentedControl
          items={[{ value: 'type', label: a.byType }, { value: 'account', label: a.byAccount }, { value: 'position', label: a.byPosition }]}
          value={by}
          onChange={setBy}
          ariaLabel={a.title}
        />
      </div>
      <div className="flex h-2.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-raised)' }} aria-hidden>
        {rows.map(r => <span key={r.key} style={{ width: `${r.share * 100}%`, background: r.color }} />)}
      </div>
      <ul className="divide-y divide-[var(--border)]">
        {rows.map(r => (
          <li key={r.key} className="flex items-center gap-3 py-2.5 text-[13px]">
            {r.kind ? <HoldingIcon kind={r.kind} size="sm" /> : <span aria-hidden className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: r.color }} />}
            <span className="flex-1 min-w-0 text-[var(--text-1)] [overflow-wrap:anywhere]">{r.label}</span>
            <span className="font-mono text-[var(--text-1)] whitespace-nowrap">{formatCurrencyShort(r.value)}</span>
            <span className="font-mono w-12 text-right" style={{ color: 'var(--text-2)' }}>{Math.round(r.share * 100)} %</span>
          </li>
        ))}
      </ul>
      {notes && <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{notes}</p>}
    </Card>
  );
}
