import { useMemo, useState } from 'react';
import { format, parse } from 'date-fns';
import { Plus, Pencil, Trash2, ChevronDown, ChevronRight } from 'lucide-react';
import { useFinance, type BalanceSnapshot, type CoOwner } from '../context/FinanceContext';
import HistoryFillModal from './HistoryFillModal';
import { ModalShell } from './ui/ModalShell';
import { NumberRow } from './ui/NumberRow';
import { netWorthFromSnapshot } from '../lib/netWorth';
import { gapText, historyRuns, isFilledMonth } from '../lib/historyGaps';
import { snapshotCoOwners } from '../lib/ownership';
import { useMonthNames } from '../hooks/useMonthNames';
import { currentMonthKey } from '../lib/date';
import {
  nearestSnapshot,
  borrowedSnapshotBase,
  historyRows,
  buildManualSnapshot,
  snapshotBalances,
  snapshotHasAssumptions,
  assumptionsToSave,
  type SnapshotBalances,
} from '../lib/snapshots';
import { dateFnsLocale } from '../i18n/locale';

interface HistoryManagerModalProps {
  onClose: () => void;
  /** When set, open directly into that month's balances editor (e.g. the
   *  balance-page "edit this month" action) instead of the month grid. */
  initialMonth?: string;
  /** Open directly into the dialog that fills in what these months lack. */
  fill?: string[];
}

/** Row status pill: distinguishes the live month, an auto-recorded snapshot, a
 *  manual (entered-by-you) snapshot, and a missing month — each with a distinct
 *  tone. Deliberately not `ProvenanceBadge`: "recorded" is real data, not a
 *  "default you haven't changed", and live must read differently from manual. */
function StatePill({ state, hm, liveLabel }: {
  state: 'live' | 'auto' | 'manual' | 'missing';
  hm: { recorded: string; entered: string; missing: string };
  liveLabel: string;
}) {
  const tone = {
    live: { label: liveLabel, bg: 'var(--violet-bg)', color: 'var(--violet)' },
    auto: { label: hm.recorded, bg: 'var(--accent-bg)', color: 'var(--accent)' },
    manual: { label: hm.entered, bg: 'var(--positive-bg)', color: 'var(--positive)' },
    missing: { label: hm.missing, bg: 'var(--surface-5)', color: 'var(--text-3)' },
  }[state];
  return (
    <span
      className="inline-flex items-center rounded-[4px] font-semibold h-[18px] px-[7px] text-[10px] shrink-0"
      style={{ background: tone.bg, color: tone.color }}
    >
      {tone.label}
    </span>
  );
}

/** What the month's figure lacks, or that it rests on a filled-in estimate. */
function GapPill({ label, estimate }: { label: string; estimate: boolean }) {
  return (
    <span
      className="inline-flex items-center rounded-[4px] font-semibold h-[18px] px-[7px] text-[10px] shrink-0"
      style={estimate ? { background: 'var(--surface-5)', color: 'var(--text-2)' } : { background: 'var(--warning-bg)', color: 'var(--warning)' }}
    >
      {label}
    </span>
  );
}

export default function HistoryManagerModal({ onClose, initialMonth, fill }: HistoryManagerModalProps) {
  const {
    t, lang, formatCurrency,
    balanceSnapshots, netWorthHistory, setManualSnapshot, deleteManualSnapshot, clearHistory, historyStores, historyGaps,
    assets, loan, pension, transition, housingMode, debts, fixedExpenses, categoryBudgets, liveBalanceSnapshot,
    savingsTargetPercent, growthReturnRate, houseGrowthRate,
  } = useFinance();
  const hm = t.historyManager;
  const dateLocale = dateFnsLocale(lang);
  const nowKey = currentMonthKey();

  const [monthsBefore, setMonthsBefore] = useState(0);
  const [editing, setEditing] = useState<string | null>(initialMonth ?? null); // month being edited
  const [filling, setFilling] = useState(fill !== undefined);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  // Whether any recorded month other than the live current one exists to clear.
  const hasPastHistory = useMemo(() => {
    const keys = new Set([...Object.keys(balanceSnapshots), ...Object.keys(netWorthHistory)]);
    keys.delete(nowKey);
    return keys.size > 0;
  }, [balanceSnapshots, netWorthHistory, nowKey]);

  const rows = useMemo(
    () => historyRows(balanceSnapshots, netWorthHistory, nowKey, monthsBefore),
    [balanceSnapshots, netWorthHistory, nowKey, monthsBefore],
  );

  // The live snapshot, used as the defaulting base when no recorded month exists.
  const liveSnapshot = useMemo<BalanceSnapshot>(() => ({
    // The homeowner slice as stored (a notified rate not yet applied), so a
    // month backfilled before the notice keeps the old rate.
    assets, loan, pension, homeowner: liveBalanceSnapshot.homeowner, transition, housingMode, debts,
    fixedExpenses, categoryBudgets,
    assumptions: { savingsTargetPercent, growthReturnRate, houseGrowthRate },
    v: 2, source: 'manual',
  }), [assets, loan, pension, liveBalanceSnapshot.homeowner, transition, housingMode, debts, fixedExpenses,
       categoryBudgets, savingsTargetPercent, growthReturnRate, houseGrowthRate]);

  const monthLabel = (key: string) =>
    format(parse(key, 'yyyy-MM', new Date()), 'MMM yyyy', { locale: dateLocale });

  const runs = useMemo(() => historyRuns(historyStores, nowKey), [historyStores, nowKey]);
  const { rangeLabel } = useMonthNames();
  // One group at a time: the asked-for months first, then a group that lacks something.
  const run = runs.find(r => r.open.some(m => fill?.includes(m))) ?? runs.find(r => r.open.length > 0) ?? runs[0];
  const missing = runs.flatMap(r => r.open).sort();

  const refValue = (key: string): number | null => {
    const snap = balanceSnapshots[key];
    if (snap) return netWorthFromSnapshot(snap);
    if (key in netWorthHistory) return netWorthHistory[key];
    return null;
  };

  if (filling && run) {
    // The key starts it over when the history changes under it (another tab, a new month).
    return <HistoryFillModal key={JSON.stringify(run)} run={run} onClose={fill ? onClose : () => setFilling(false)} />;
  }

  if (editing) {
    const base = balanceSnapshots[editing] ?? borrowedSnapshotBase(nearestSnapshot(balanceSnapshots, editing) ?? liveSnapshot);
    // Opened straight into this month (balance-page "edit this month"): save/cancel
    // closes the modal rather than dropping to the grid the user never saw.
    const done = editing === initialMonth ? onClose : () => setEditing(null);
    const coOwners = snapshotCoOwners(assets.coOwners, editing);
    return (
      <SnapshotEditor
        monthKey={editing}
        monthTitle={monthLabel(editing)}
        initial={snapshotBalances(base, { savingsTargetPercent, growthReturnRate, houseGrowthRate })}
        base={base}
        coOwners={coOwners}
        noDebts={base.debts === undefined && historyGaps[editing]?.includes('debt') === true}
        onCancel={done}
        onSave={(balances) => {
          setManualSnapshot(editing, buildManualSnapshot(base, balances, editing, coOwners));
          done();
        }}
      />
    );
  }

  return (
    <ModalShell
      title={hm.title}
      onClose={onClose}
      closeLabel={hm.cancel}
      panelClassName="sm:min-w-[520px] sm:max-w-xl space-y-4 max-h-[85vh] flex flex-col"
    >
      <p className="text-[12px] leading-relaxed shrink-0" style={{ color: 'var(--text-3)' }}>{hm.desc}</p>

      {run && (
        <div className="shrink-0 rounded-[8px] border p-3 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
          <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
            {missing.length
              ? t.historyFill.note[gapText(missing.map(m => historyGaps[m]))].replace('{months}', rangeLabel(missing))
              : t.historyFill.again.replace('{months}', rangeLabel(run.months))}
          </p>
          <button
            onClick={() => setFilling(true)}
            className="shrink-0 px-3 py-1.5 rounded-[6px] text-[12px] font-semibold border"
            style={{ borderColor: 'var(--border)', color: 'var(--accent)' }}
          >
            {missing.length ? t.historyFill.open : hm.edit}
          </button>
        </div>
      )}

      <div className="space-y-1 overflow-y-auto -mx-1 px-1">
        {rows.map(row => {
          const isCurrent = row.monthKey === nowKey;
          const ref = refValue(row.monthKey);
          const gap = historyGaps[row.monthKey];
          const filled = isFilledMonth(historyStores, row.monthKey);
          return (
            <div key={row.monthKey} className="flex items-center gap-3 py-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
              <div className="w-[76px] shrink-0">
                <span className="text-[12px] font-medium capitalize" style={{ color: 'var(--text-2)' }}>{monthLabel(row.monthKey)}</span>
              </div>
              <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatePill state={isCurrent ? 'live' : row.state} hm={hm} liveLabel={t.netWorthEditor.live} />
                {(gap || filled) && (
                  <GapPill
                    estimate={filled}
                    label={filled ? t.historyFill.pillEstimate : row.state === 'missing' ? t.historyFill.pillTotal : t.historyFill.pillDebt}
                  />
                )}
                <span className="text-[12px] font-mono" style={{ color: ref === null ? 'var(--text-3)' : 'var(--text-1)' }}>
                  {ref === null ? '—' : formatCurrency(ref)}
                </span>
              </div>
              {!isCurrent && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => setEditing(row.monthKey)}
                    className="p-1.5 rounded-md transition-colors"
                    style={{ color: 'var(--text-3)' }}
                    onMouseEnter={e => { e.currentTarget.style.color = 'var(--text-1)'; }}
                    onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-3)'; }}
                    title={row.state === 'missing' ? hm.add : hm.edit}
                    aria-label={row.state === 'missing' ? hm.add : hm.edit}
                  >
                    {row.state === 'missing' ? <Plus size={14} /> : <Pencil size={14} />}
                  </button>
                  {row.state === 'manual' && (
                    confirmDelete === row.monthKey ? (
                      <button
                        onClick={() => { deleteManualSnapshot(row.monthKey); setConfirmDelete(null); }}
                        className="px-2 py-1 rounded-md text-[11px] font-semibold"
                        style={{ background: 'var(--negative-bg)', color: 'var(--negative)' }}
                      >
                        {hm.deleteConfirm}
                      </button>
                    ) : (
                      <button
                        onClick={() => setConfirmDelete(row.monthKey)}
                        className="p-1.5 rounded-md transition-colors"
                        style={{ color: 'var(--text-3)' }}
                        onMouseEnter={e => { e.currentTarget.style.color = 'var(--negative)'; }}
                        onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-3)'; }}
                        title={hm.delete}
                        aria-label={hm.delete}
                      >
                        <Trash2 size={14} />
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <button
        onClick={() => setMonthsBefore(m => m + 12)}
        className="shrink-0 w-full py-2 rounded-[8px] text-[12px] font-semibold border transition-colors"
        style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}
      >
        {hm.addEarlier}
      </button>

      {hasPastHistory && (
        confirmClear ? (
          <div className="shrink-0 flex items-center gap-2">
            <button
              onClick={() => { clearHistory(); setConfirmClear(false); }}
              className="flex-1 py-2 rounded-[8px] text-[12px] font-semibold"
              style={{ background: 'var(--negative-bg)', color: 'var(--negative)' }}
            >
              {hm.clearHistoryConfirm}
            </button>
            <button
              onClick={() => setConfirmClear(false)}
              className="px-3 py-2 rounded-[8px] text-[12px] font-semibold border"
              style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}
            >
              {hm.cancel}
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirmClear(true)}
            className="shrink-0 w-full py-2 text-[12px] font-semibold transition-colors"
            style={{ color: 'var(--text-3)' }}
            onMouseEnter={e => { e.currentTarget.style.color = 'var(--negative)'; }}
            onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-3)'; }}
          >
            {hm.clearHistory}
          </button>
        )
      )}
    </ModalShell>
  );
}

// ── The per-month balances editor ────────────────────────────────────────────

function SnapshotEditor({
  monthKey, monthTitle, initial, base, coOwners, noDebts, onCancel, onSave,
}: {
  monthKey: string;
  monthTitle: string;
  initial: SnapshotBalances;
  base: BalanceSnapshot;
  coOwners: CoOwner[];
  /** The month's debts were never recorded, so the figure has none in it. */
  noDebts: boolean;
  onCancel: () => void;
  onSave: (balances: SnapshotBalances) => void;
}) {
  const { t, formatCurrency } = useFinance();
  const hm = t.historyManager;
  const f = hm.fields;
  const [b, setB] = useState<SnapshotBalances>(initial);
  // The values the editor opened with. `initial` is rebuilt from live rates on
  // every render, so comparing against it after a background reload would read
  // an untouched v1 month as edited.
  const [opened] = useState<SnapshotBalances>(initial);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const set = (patch: Partial<SnapshotBalances>) => setB(prev => ({ ...prev, ...patch }));
  const setAccount = (id: string, balance: number) =>
    set({ savingsAccounts: b.savingsAccounts.map(s => (s.id === id ? { ...s, balance } : s)) });
  const setDebt = (id: string, balance: number) =>
    set({ debts: b.debts.map(d => (d.id === id ? { ...d, balance } : d)) });

  const preview = netWorthFromSnapshot(buildManualSnapshot(base, b, monthKey, coOwners));

  return (
    <ModalShell
      title={`${hm.balances} · ${monthTitle}`}
      onClose={onCancel}
      closeLabel={hm.cancel}
      panelClassName="sm:min-w-[520px] sm:max-w-xl space-y-4 max-h-[85vh] flex flex-col"
      footer={
        <div className="shrink-0 flex gap-2 pt-2">
          <button
            onClick={onCancel}
            className="flex-1 py-2.5 rounded-[8px] text-[13px] font-semibold border"
            style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}
          >
            {hm.cancel}
          </button>
          <button
            onClick={() => onSave({ ...b, assumptions: assumptionsToSave(base, opened, b) })}
            className="flex-1 py-2.5 rounded-[8px] text-[13px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)]"
          >
            {hm.save}
          </button>
        </div>
      }
    >
      <div className="overflow-y-auto -mx-1 px-1 space-y-3">
        <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--text-3)' }}>
          <span>{noDebts ? t.historyFill.monthNoDebt : hm.note}</span>
          <span className="font-mono font-semibold" style={{ color: 'var(--text-1)' }}>{formatCurrency(preview)}</span>
        </div>

        <NumberRow label={f.portfolio} value={b.portfolio} onCommit={v => set({ portfolio: v })} />
        <NumberRow label={f.houseValue} value={b.houseValue} onCommit={v => set({ houseValue: v })} />
        <NumberRow label={f.houseDebt} value={b.houseDebt} onCommit={v => set({ houseDebt: v })} />
        <NumberRow label={f.crypto} value={b.crypto} onCommit={v => set({ crypto: v })} />
        <NumberRow label={f.bsu} value={b.bsu} onCommit={v => set({ bsu: v })} />
        <NumberRow label={f.buffer} value={b.bufferAccount} onCommit={v => set({ bufferAccount: v })} />
        {b.savingsAccounts.map(s => (
          <NumberRow key={s.id} label={s.name} value={s.balance} onCommit={v => setAccount(s.id, v)} />
        ))}
        {b.debts.map(d => (
          <NumberRow key={d.id} label={d.name} value={d.balance} onCommit={v => setDebt(d.id, v)} />
        ))}
        <NumberRow label={f.otp} value={b.otpBalance} onCommit={v => set({ otpBalance: v })} />
        <NumberRow label={f.ips} value={b.ipsBalance} onCommit={v => set({ ipsBalance: v })} />
        <NumberRow label={f.pkb} value={b.pkbBalance} onCommit={v => set({ pkbBalance: v })} />

        <button
          onClick={() => setAdvancedOpen(o => !o)}
          className="flex items-center gap-1 text-[12px] font-semibold pt-1"
          style={{ color: 'var(--text-2)' }}
        >
          {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {hm.advanced}
        </button>
        {advancedOpen && b.assumptions && (
          <div className="space-y-3 pl-1">
            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              {snapshotHasAssumptions(base) ? hm.advancedHint : t.assetPage.assumptionsNotRecorded}
            </p>
            <NumberRow
              label={f.savingsTarget}
              value={b.assumptions.savingsTargetPercent}
              onCommit={v => set({ assumptions: { ...b.assumptions!, savingsTargetPercent: v } })}
            />
            <NumberRow
              label={f.growthRate}
              value={b.assumptions.growthReturnRate}
              onCommit={v => set({ assumptions: { ...b.assumptions!, growthReturnRate: v } })}
            />
            <NumberRow
              label={f.houseGrowthRate}
              value={b.assumptions.houseGrowthRate}
              onCommit={v => set({ assumptions: { ...b.assumptions!, houseGrowthRate: v } })}
            />
          </div>
        )}
      </div>
    </ModalShell>
  );
}
