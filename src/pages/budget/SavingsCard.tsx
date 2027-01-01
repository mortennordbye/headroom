import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { PlusCircle, Trash2, PiggyBank, ShieldCheck, Home, TrendingUp, Target, type LucideIcon } from 'lucide-react';
import { usePct } from '../../hooks/usePct';
import { useFinance, type Saving } from '../../context/FinanceContext';
import ConfirmModal from '../../components/ConfirmModal';
import SavingDialog from '../../components/SavingDialog';
import { SavingsAllocationPanel } from '../../components/SavingsAllocationPanel';
import { Card } from '../../components/ui/Card';
import { ModalShell } from '../../components/ui/ModalShell';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { SectionLabel } from '../../components/ui/SectionLabel';
import { CHART } from '../../lib/chartColors';
import { currentMonthKey } from '../../lib/date';
import { savingRow, balanceAssetsForMonth, goalNamesLabel, type SavingRow, type SavingRowKind } from '../../lib/savingRow';
import { isPercentSavings, isRestSavings } from '../../lib/savingsRate';

// Money retained rather than spent. Not in `expenseColor`: a saving has no
// expense type, and giving it one was how it kept being mistaken for a bill.
const SAVING_COLOR = CHART.brass;

// One glyph and tone per kind of savings destination, so a goal pot, the
// buffer and an invested position don't read as the same row.
const SAVING_KIND_STYLE: Record<SavingRowKind, { Icon: LucideIcon; color: string }> = {
  goal: { Icon: Target, color: 'var(--brass)' },
  account: { Icon: PiggyBank, color: 'var(--text-2)' },
  buffer: { Icon: ShieldCheck, color: 'var(--slate)' },
  bsu: { Icon: Home, color: 'var(--teal)' },
  invested: { Icon: TrendingUp, color: 'var(--positive)' },
};

/**
 * The Budget page's savings card ("Sparing"): the savings target with how much of
 * it is automated, and the list of transfers, with its own dialogs and delete
 * confirm. Its own table, deliberately NOT part of the fixed-expense list: money
 * moved to a savings account, funds or BSU is retained, not spent, so it gets its
 * own total and is excluded from "faste utgifter". `readOnly` is a past month,
 * which shows recorded rows; `fixedTotal` is the page's fixed-cost figure, which
 * the target is measured against.
 */
export function SavingsCard({ readOnly, fixedTotal }: { readOnly: boolean; fixedTotal: number }) {
  const {
    t, currentMonth, savings, setSavings, viewSavings, savingsContributions, planPaydown, monthSavingsTargetPercent, effectiveIncome,
    goals, assets, balanceSnapshots, formatCurrencyShort: formatCurrency, formatCurrencyShort,
  } = useFinance();
  const { fmtPct } = usePct();

  // The savings target in kroner, resolved the same way calcRecommendations does
  // it: a share of income minus CONSUMPTION (never of everything, or automating a
  // transfer would shrink the target it is measured against). Shown beside the
  // savings list, which is the one place it belongs. This month's target, so a
  // month adjusted to save less isn't shown as falling short of the plan. The
  // plan's own loan paydowns are saving, not consumption, so they are out of
  // `fixedTotal` and count as automated.
  const savingsTargetAmount = useMemo(
    () => Math.max(0, Math.round((effectiveIncome - fixedTotal) * (monthSavingsTargetPercent / 100))),
    [effectiveIncome, fixedTotal, monthSavingsTargetPercent],
  );
  const savingsAutomated = savingsContributions + planPaydown;
  const savingsProgressPct = savingsTargetAmount > 0
    ? (savingsAutomated / savingsTargetAmount) * 100
    : 0;
  const savingsRemaining = Math.max(0, savingsTargetAmount - savingsAutomated);

  // Its own dialog (src/components/SavingDialog.tsx), because a saving is its own
  // record: no expense type, no envelope tracking, and the destination is the
  // whole point rather than an option. The allocation panel is a second view of
  // the same list — the plan behind it — reached from the target block below.
  const [savingDialog, setSavingDialog] = useState<{ editing?: Saving } | null>(null);
  const openSavingDialog = (editing?: Saving) => setSavingDialog({ editing });
  const [allocationOpen, setAllocationOpen] = useState(false);
  const saveSaving = (payload: Omit<Saving, 'id'>) => {
    setSavings(
      savingDialog?.editing
        ? savings.map(sv => (sv.id === savingDialog.editing!.id ? { ...sv, ...payload } : sv))
        : [...savings, { id: crypto.randomUUID(), ...payload }],
    );
    setSavingDialog(null);
  };

  // Display label for a saving's destination (its account already resolved).
  const savingTargetLabel = (sv: Saving, row: SavingRow): string => {
    if (sv.destinationKind === 'savingsAccount') {
      return row.account ? `${t.expenseDestination.savings}: ${row.account.name}` : t.budgetPage.savingAccountMissing;
    }
    if (sv.destinationKind === 'bufferAccount') return t.expenseDestination.buffer;
    if (sv.destinationKind === 'bsu') return assets.bsuUsed ? t.budgetPage.savingBsuUsed : t.expenseDestination.bsu;
    return t.expenseDestination.portfolio;
  };

  const [pendingDelete, setPendingDelete] = useState<Saving | null>(null);
  const confirmDelete = () => {
    if (!pendingDelete) return;
    setSavings(savings.filter(sv => sv.id !== pendingDelete.id));
    setPendingDelete(null);
  };

  // Where the savings rows read their destination balances for this month.
  const savingsBalanceAssets = balanceAssetsForMonth(format(currentMonth, 'yyyy-MM'), currentMonthKey(), assets, balanceSnapshots);

  // The savings list. Its own renderer rather than a reuse of the
  // fixed-expenses card's: a saving has no expense type to colour by, no envelope
  // to reconcile, and its destination is not an optional extra but the thing it IS — so the target
  // reads as the second line of the row rather than as a footnote about
  // automation. Sharing the expense renderer is what made a transfer look like a
  // bill with a label stuck on it.
  const renderSavings = () => (
    <div
      className="rounded-[10px] border border-[var(--border)] overflow-hidden"
      style={{ borderLeft: `3px solid ${SAVING_COLOR}` }}
    >
      <div className="px-3.5">
        {viewSavings.map((sv) => {
          const row = savingRow(sv, goals, assets, savingsBalanceAssets);
          const { Icon, color } = SAVING_KIND_STYLE[row.kind];
          const target = savingTargetLabel(sv, row);
          // A saving still pointing at a used (closed) BSU moves nothing: say so.
          const bsuClosed = sv.destinationKind === 'bsu' && !!assets.bsuUsed;
          const icon = <Icon size={12} strokeWidth={2.25} className="shrink-0 mt-[3px]" style={{ color }} aria-hidden />;
          return (
          <div key={sv.id} className="py-4 border-b border-[var(--border)] last:border-0">
            {/* A long name wraps rather than truncates in the narrow column. */}
            <div className="flex items-start justify-between gap-2 group">
              {readOnly ? (
                <span className="flex items-start gap-2 text-[13px] leading-snug font-medium text-[var(--text-1)] min-w-0">
                  {icon}
                  <span className="break-words min-w-0">{sv.name}</span>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`${t.edit} — ${sv.name}`}
                  className="flex items-start gap-2 text-[13px] leading-snug font-medium text-[var(--text-1)] cursor-pointer hover:text-[var(--accent)] transition-colors min-w-0 text-left"
                  onClick={() => openSavingDialog(sv)}
                >
                  {icon}
                  <span className="break-words min-w-0">{sv.name}</span>
                </button>
              )}
              <div className="flex items-center gap-2 shrink-0 leading-snug">
                {readOnly ? (
                  <span className="text-[13px] font-mono font-medium text-[var(--text-1)]">{formatCurrency(sv.amount)}</span>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-label={`${t.edit} — ${sv.name}`}
                      className="text-[13px] font-mono font-medium text-[var(--text-1)] cursor-pointer hover:text-[var(--accent)] transition-colors"
                      onClick={() => openSavingDialog(sv)}
                    >
                      {formatCurrency(sv.amount)}
                    </button>
                    <button
                      onClick={() => setPendingDelete(sv)}
                      aria-label={`${t.delete} — ${sv.name}`}
                      className="text-[var(--text-2)] hover:text-[var(--negative)] row-action"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
            {/* Where it goes, and what was there in the month on screen. A goal
                pot names its goals (the account stays in the tooltip and for
                screen readers); the balance is left out when it isn't known. */}
            <div className="mt-1 pl-5 flex items-baseline justify-between gap-2 text-[10px]" style={{ color: row.accountMissing ? 'var(--negative)' : bsuClosed ? 'var(--warning)' : 'var(--text-3)' }}>
              <span className="flex items-center gap-1 uppercase tracking-wider min-w-0" title={target}>
                <span aria-hidden>→</span>
                <span className={row.accountMissing || bsuClosed ? undefined : 'truncate'}>
                  {row.goals.length ? t.budgetPage.savingGoalPot.replace('{goal}', goalNamesLabel(row.goals)) : target}
                </span>
                {row.goals.length > 0 && <span className="sr-only">({target})</span>}
              </span>
              {row.balance !== null && (
                <span className="font-mono tabular-nums shrink-0">
                  <span className="sr-only">{t.budgetPage.savingBalance} </span>
                  {formatCurrencyShort(row.balance)}
                </span>
              )}
            </div>
            {/* A derived amount is recomputed monthly, so say so — otherwise
                next month's different figure looks like the app changed it.
                Sentence case: in this narrow column the tracked capitals
                wrapped into ragged lines. */}
            {(isPercentSavings(sv) || isRestSavings(sv)) && (
              <div className="mt-0.5 pl-5 text-[10px] leading-snug" style={{ color: 'var(--brass)' }}>
                {isRestSavings(sv)
                  ? t.budgetPage.savingsTakesRest
                  : t.budgetPage.savingsFollowsIncome.replace('{percent}', fmtPct(sv.percent))}
              </div>
            )}
            {sv.paused && (
              <div className="mt-0.5 pl-5 text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>
                {t.expenseDestination.pausedLabel}
              </div>
            )}
          </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
      <Card padding="none" className="lg:col-span-3 p-5 md:p-7 space-y-5 flex flex-col">
        <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
          <SectionLabel as="h2">{t.budgetPage.savingsCardTitle}</SectionLabel>
          {!readOnly && (
            <button
              onClick={() => openSavingDialog()}
              aria-label={`${t.add} — ${t.budgetPage.savingsCardTitle}`}
              className="text-[var(--accent)] hover:opacity-70 transition-opacity"
            >
              <PlusCircle size={18} strokeWidth={2} />
            </button>
          )}
        </div>
        <p className="text-[11px] leading-snug" style={{ color: 'var(--text-3)' }}>
          {t.budgetPage.savingsCardHint}
        </p>

        {/* Target progress. This is what makes the column worth its width: the
            list alone is short, and the question it always raises — "is this
            enough?" — is answered right here rather than on another page. */}
        <div className="rounded-[10px] border border-[var(--border)] p-3.5 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>
              {t.budgetPage.savingsTargetLabel}
            </span>
            <span className="text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{fmtPct(monthSavingsTargetPercent, 0)}</span>
          </div>
          <div className="font-mono text-[19px] font-medium tabular-nums" style={{ color: 'var(--text-1)' }}>
            {formatCurrency(savingsTargetAmount)}
          </div>
          <ProgressBar
            pct={savingsProgressPct}
            color={savingsRemaining === 0 ? 'var(--positive)' : 'var(--brass)'}
            heightClass="h-1.5"
          />
          <div className="space-y-1.5 text-[12px]">
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-2)' }}>{t.budgetPage.savingsAutomated}</span>
              <span className="font-mono tabular-nums" style={{ color: 'var(--text-1)' }}>{formatCurrency(savingsAutomated)}</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-2)' }}>{t.budgetPage.savingsRemaining}</span>
              <span className="font-mono tabular-nums" style={{ color: savingsRemaining > 0 ? 'var(--brass)' : 'var(--positive)' }}>
                {formatCurrency(savingsRemaining)}
              </span>
            </div>
          </div>
          {/* The plan behind the list: how the target should be split across
              destinations, and what of it is already running. A second view of
              the same savings, so it belongs with the target rather than on
              the "+" that adds a single one. */}
          {!readOnly && (
            <button
              onClick={() => setAllocationOpen(true)}
              className="text-[11.5px] font-medium text-[var(--accent)] hover:opacity-70 transition-opacity"
            >
              {t.savingsAllocation.title} →
            </button>
          )}
        </div>

        <div className="flex-1 flex flex-col">
          {viewSavings.length === 0 ? (
            <p className="text-[13px]" style={{ color: 'var(--text-3)' }}>{t.budgetPage.savingsCardEmpty}</p>
          ) : (
            <>
              {renderSavings()}
              <div className="pt-5 mt-auto flex justify-between items-baseline">
                <SectionLabel>{t.aggregate}</SectionLabel>
                <span className="text-xl font-bold font-mono text-[var(--text-1)]">{formatCurrency(savingsContributions)}</span>
              </div>
            </>
          )}
        </div>
      </Card>
      {/* Portals: they add nothing to the page's grid. */}
      {savingDialog && (
        <SavingDialog
          saving={savingDialog.editing}
          onSave={saveSaving}
          onClose={() => setSavingDialog(null)}
        />
      )}
      {allocationOpen && (
        <ModalShell
          // Named after the card it opens from, not after "fordeling" — it is now
          // the whole savings view, not just the split.
          title={t.budgetPage.savingsCardTitle}
          onClose={() => setAllocationOpen(false)}
          closeLabel={t.onboarding.close}
          panelClassName="sm:min-w-[520px] sm:max-w-[600px] w-full max-h-[80vh] overflow-y-auto"
        >
          <SavingsAllocationPanel bare />
        </ModalShell>
      )}
      {pendingDelete && (
        <ConfirmModal
          title={t.confirmDelete}
          message={t.budgetPage.confirmDeleteSaving}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </>
  );
}
