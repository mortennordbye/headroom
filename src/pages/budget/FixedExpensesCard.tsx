import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { PlusCircle, Trash2, Wallet, Repeat } from 'lucide-react';
import { useFinance, type ExpenseType, type FixedExpense } from '../../context/FinanceContext';
import ConfirmModal from '../../components/ConfirmModal';
import ExpenseDialog from '../../components/ExpenseDialog';
import { Card } from '../../components/ui/Card';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { ProvenanceBadge } from '../../components/ui/ProvenanceBadge';
import { SectionLabel } from '../../components/ui/SectionLabel';
import { DEFAULT_FIXED_EXPENSES } from '../../lib/appDefaults';
import { budgetSuggestions } from '../../lib/budgetSuggestions';
import { isCategoryKey } from '../../lib/categories';
import { currentMonthKey } from '../../lib/date';
import { debtServiceLine } from '../../lib/debt';
import { shareEnvelopeRollover, type Envelope, type EnvelopeStatus } from '../../lib/envelopes';
import { provenanceOf } from '../../lib/provenance';
import type { RecurringSuggestion } from '../../lib/recurring';
import { debtsForMonth } from '../../lib/snapshots';
import { expenseColor } from './expenseColor';

// The starter expenses a new user gets, by id, with their example amounts.
const SEED_AMOUNTS = new Map(DEFAULT_FIXED_EXPENSES.map(e => [e.id, e.amount]));

// Envelope draw-down status → colour token (under = healthy, near = caution, over = alert).
const ENVELOPE_STATUS_COLOR: Record<EnvelopeStatus, string> = {
  under: 'var(--accent)',
  near: 'var(--warning)',
  over: 'var(--negative)',
};

// Slim actual-vs-budgeted meter shown under a linked fixed expense: how much of
// the envelope real spending has drawn down, and what's left (or overspent).
// A rollover envelope's room is its budget plus what it carried in.
function EnvelopeBar({ envelope, formatCurrency, labels }: {
  envelope: Envelope;
  formatCurrency: (n: number) => string;
  labels: { left: string; over: string; carried: string };
}) {
  const color = ENVELOPE_STATUS_COLOR[envelope.status];
  const room = envelope.budgeted + envelope.carried;
  const pct = room > 0 ? Math.min(100, (envelope.actual / room) * 100) : 0;

  return (
    <div className="mt-2 pl-[15px] space-y-1">
      <ProgressBar pct={pct} heightClass="h-[3px]" color={envelope.status === 'over' ? 'var(--rust)' : color} />
      <div className="flex items-center justify-between text-[11px] font-mono text-[var(--text-2)]">
        <span>{formatCurrency(envelope.actual)} / {formatCurrency(room)}</span>
        <span
          className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-semibold"
          style={{ color, background: `color-mix(in srgb, ${color} 15%, transparent)` }}
        >
          {envelope.overspent > 0
            ? `${formatCurrency(envelope.overspent)} ${labels.over}`
            : `${formatCurrency(envelope.remaining)} ${labels.left}`}
        </span>
      </div>
      {envelope.carried > 0 && (
        <div className="text-[11px] font-mono text-[var(--text-3)]">
          {labels.carried.replace('{amount}', formatCurrency(envelope.carried))}
        </div>
      )}
    </div>
  );
}

/**
 * The Budget page's fixed-expenses card ("Faste utgifter"): the rows by type with
 * their envelope bars, the suggestion boxes and the total, with its own add/edit
 * dialog and delete confirm. `readOnly` is a past month, which shows recorded
 * rows; `total` is the page's figure, less the savings plan's loan paydowns.
 */
export function FixedExpensesCard({ readOnly, total }: { readOnly: boolean; total: number }) {
  const {
    t, currentMonth, fixedExpenses, setFixedExpenses, viewFixedExpenses, fixedExpensesFromSnapshot, touched, markTouched,
    debts, savingsAllocations, housingMode, balanceSnapshots, reconciliation, dailyTransactions, planPaydown, formatCurrency,
    dismissedLinkSuggestions, dismissLinkSuggestion, dismissedRecurringSuggestions, dismissRecurringSuggestion,
  } = useFinance();
  const monthKey = format(currentMonth, 'yyyy-MM');

  // Group the fixed-expense list by type so each category (Fast / Variabel /
  // Abonnement / Forsikring) reads as its own labelled block. Every expense is
  // still shown; only the visual grouping changes. Untyped legacy rows fall into
  // 'fixed', matching `expenseColor` and `fixedExpenseTotalsByType`.
  //
  // Savings live in their own array and their own "Sparing" card: moving money
  // to funds or a savings account is not an expense, and burying it here made a
  // large transfer read as a bill (and pushed "faste utgifter" to a share of
  // income that looked alarming). Debt/mortgage paydown deliberately stays an
  // expense — the gross payment is mostly interest and it does leave for good.
  const spendGroups = useMemo(() => {
    const order: ExpenseType[] = ['fixed', 'variable', 'subscription', 'insurance'];
    const byType = new Map<ExpenseType, FixedExpense[]>();
    for (const e of viewFixedExpenses) {
      const type = e.type ?? 'fixed';
      const bucket = byType.get(type);
      if (bucket) bucket.push(e);
      else byType.set(type, [e]);
    }
    return order
      .map((type) => ({ type: type, expenses: byType.get(type) ?? [] }))
      .filter((g) => g.expenses.length > 0);
  }, [viewFixedExpenses]);

  // Add/edit runs in the dedicated ExpenseDialog (src/components/ExpenseDialog.tsx),
  // not the shared EditModal — it groups essentials, the "what happens to the
  // money" destination, and advanced tracking/matching options.
  const [expenseDialog, setExpenseDialog] = useState<{ editing?: FixedExpense } | null>(null);
  const openExpenseDialog = (editing?: FixedExpense) => setExpenseDialog({ editing });
  const saveExpense = (payload: Omit<FixedExpense, 'id'>) => {
    const id = expenseDialog?.editing?.id ?? crypto.randomUUID();
    // The rollover switch belongs to the envelope: expenses sharing it follow.
    setFixedExpenses(shareEnvelopeRollover(
      expenseDialog?.editing
        ? fixedExpenses.map(e => (e.id === id ? { ...e, ...payload } : e))
        : [...fixedExpenses, { id, ...payload }],
      id,
    ));
    if (expenseDialog?.editing) markTouched(`fixedExpenses.${id}.amount`);
    setExpenseDialog(null);
  };

  const [pendingDelete, setPendingDelete] = useState<FixedExpense | null>(null);
  const confirmDelete = () => {
    if (!pendingDelete) return;
    setFixedExpenses(fixedExpenses.filter(e => e.id !== pendingDelete.id));
    setPendingDelete(null);
  };

  // Display label for a paydown expense's target (or null if none).
  const destinationLabelFor = (e: FixedExpense): string | null => {
    if (e.destinationKind === 'debt') {
      const d = debts.find(x => x.id === e.debtId);
      return d ? `${t.expenseDestination.debt}: ${d.name}` : t.expenseDestination.targetMissing;
    }
    if (e.destinationKind === 'mortgage') {
      return housingMode === 'first_buyer' ? t.expenseDestination.pausedNoMortgage : t.expenseDestination.mortgagePayment;
    }
    return null;
  };

  // Collision detector: unlinked fixed expenses that look like they double-count
  // with tracked spending (e.g. a "Mat" line while groceries also flow in as
  // transactions). Dismissals persist; linking resolves it for good.
  const suggestions = useMemo(
    () => budgetSuggestions(dailyTransactions, fixedExpenses, monthKey, { recurring: dismissedRecurringSuggestions, links: dismissedLinkSuggestions }),
    [dailyTransactions, fixedExpenses, monthKey, dismissedRecurringSuggestions, dismissedLinkSuggestions],
  );
  const linkSuggestions = suggestions.links;
  const linkExpenseToCategory = (expenseId: string, category: string) =>
    setFixedExpenses(fixedExpenses.map(e => e.id === expenseId ? { ...e, category: isCategoryKey(category) ? category : undefined } : e));

  // Recurring-payment detector: a merchant charging a steady amount ~monthly that
  // isn't yet a fixed expense. One tap creates a matching fixed expense (as a
  // pattern envelope, so it draws down instead of double-counting). Dismissals persist.
  const recurringSuggestions = suggestions.recurring;
  // Informational only — not folded into totalFixedExpenses (which drives budget
  // math); surfaces what the debts are paid in the month on screen, from that
  // month's debts and fixed expenses, as the plan-paydown line above it does.
  // A counted debt whose payment was never entered adds 0, so the line says so.
  const debtService = debtServiceLine(
    debtsForMonth(balanceSnapshots, debts, monthKey, currentMonthKey()),
    viewFixedExpenses, savingsAllocations, monthKey,
  );
  const makeFixedFromRecurring = (s: RecurringSuggestion) => {
    setFixedExpenses([...fixedExpenses, { id: crypto.randomUUID(), name: s.label, amount: s.amount, type: 'fixed', category: s.category, match: s.key }]);
    dismissRecurringSuggestion(s.key);
  };
  // A starter expense still on its example amount, never set by the user: flag it as a Default.
  const isDefaultSeed = (e: FixedExpense) => {
    const seed = SEED_AMOUNTS.get(e.id);
    return seed !== undefined && provenanceOf(e.amount, seed, `fixedExpenses.${e.id}.amount` in touched) === 'default';
  };

  // One category block (coloured edge + tinted header + its rows). A closure
  // rather than a child component, so it keeps using the editing state, envelope
  // reconciliation and handlers above without threading them as props.
  const renderGroup = (group: { type: ExpenseType; expenses: FixedExpense[] }) => (
            // Each category is its own card: a coloured left edge + a tinted
            // header band make the grouping unmistakable, and the rows live
            // inside so a category reads as one bounded block.
            <div
              key={group.type}
              className="mt-3 first:mt-0 rounded-[10px] border border-[var(--border)] overflow-hidden"
              style={{ borderLeft: `3px solid ${expenseColor(group.type)}` }}
            >
              <div
                className="flex items-center gap-2 px-3.5 py-2 text-[11px] font-bold uppercase tracking-wider"
                style={{
                  color: 'var(--text-1)',
                  background: `color-mix(in srgb, ${expenseColor(group.type)} 9%, transparent)`,
                }}
              >
                <span className="w-[8px] h-[8px] rounded-[2px] shrink-0" style={{ background: expenseColor(group.type) }} />
                {t.expenseType[group.type]}
              </div>
              <div className="px-3.5">
              {group.expenses.map((expense) => {
            // Envelope reconciliation, shown only for a linked expense that has
            // real spend or carried-in room this month (keeps the list quiet for non-syncers). When
            // several expenses share a category, the shared bar renders once,
            // under the first of them.
            const envelope = reconciliation.byExpenseId.get(expense.id);
            const showEnvelope = !!envelope && (envelope.actual > 0 || envelope.carried > 0) && envelope.expenseIds[0] === expense.id;
            const isOver = envelope?.status === 'over';
            return (
            <div
              key={expense.id}
              className={`relative py-4 border-b border-[var(--border)] last:border-0 ${isOver ? 'pl-2.5' : ''}`}
            >
              {/* Over-budget accent: a rounded bar inset from the row edges so
                  two adjacent over-budget rows read separately, not as one bar. */}
              {isOver && <span aria-hidden className="absolute left-0 top-3.5 bottom-3.5 w-[3px] rounded-full bg-[var(--rust)]" />}
              {/* gap-3 so a truncated name never butts straight into the amount
                  ("Aksjer og…13 444,00 kr") in the narrow Sparing column. */}
              <div className="flex items-center justify-between gap-3 group">
                {readOnly ? (
                  <span className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-1)] min-w-0">
                    <span className="w-[7px] h-[7px] rounded-[2px] shrink-0" style={{ background: expenseColor(expense.type) }} />
                    <span className="truncate">{expense.name}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`${t.edit} — ${expense.name}`}
                    className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-1)] cursor-pointer hover:text-[var(--accent)] transition-colors min-w-0 text-left"
                    onClick={() => openExpenseDialog(expense)}
                  >
                    <span className="w-[7px] h-[7px] rounded-[2px] shrink-0" style={{ background: expenseColor(expense.type) }} />
                    <span className="truncate">{expense.name}</span>
                    {isDefaultSeed(expense) && <ProvenanceBadge kind="default" className="shrink-0" />}
                  </button>
                )}
                <div className="flex items-center gap-3 shrink-0">
                  {readOnly ? (
                    <span className="text-[13px] font-mono font-medium text-[var(--text-1)]">
                      {formatCurrency(expense.amount)}
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        aria-label={`${t.edit} — ${expense.name}`}
                        className="text-[13px] font-mono font-medium text-[var(--text-1)] cursor-pointer hover:text-[var(--accent)] transition-colors"
                        onClick={() => openExpenseDialog(expense)}
                      >
                        {formatCurrency(expense.amount)}
                      </button>
                      <button
                        onClick={() => setPendingDelete(expense)}
                        aria-label={`${t.delete} — ${expense.name}`}
                        className="text-[var(--text-2)] hover:text-[var(--negative)] row-action"
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              {expense.destinationKind && destinationLabelFor(expense) && (
                <div className="mt-1 pl-[15px] flex items-center gap-1 text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>
                  <span aria-hidden>→</span> {destinationLabelFor(expense)}{expense.followsLoan && ` · ${t.budgetPage.followsLoan}`}
                </div>
              )}
              {showEnvelope && <EnvelopeBar envelope={envelope} formatCurrency={formatCurrency} labels={{ left: t.envelopeLeft, over: t.envelopeOver, carried: t.envelopeCarried }} />}
            </div>
            );
              })}
              </div>
            </div>
  );

  return (
    <>
      <Card data-tour="fixed-expenses" padding="none" className="lg:col-span-4 p-5 md:p-7 space-y-5">
        <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
          <SectionLabel as="h2">{t.fixedCosts}</SectionLabel>
          {!readOnly && (
            <button
              onClick={() => openExpenseDialog()}
              aria-label={`${t.add} — ${t.fixedCosts}`}
              className="text-[var(--accent)] hover:opacity-70 transition-opacity"
            >
              <PlusCircle size={18} strokeWidth={2} />
            </button>
          )}
        </div>
        {readOnly && (
          <p className="text-[11px] leading-snug" style={{ color: 'var(--text-3)' }}>
            {fixedExpensesFromSnapshot ? t.fixedExpensesRecorded : t.fixedExpensesNotRecorded}
          </p>
        )}
        {!readOnly && linkSuggestions.length > 0 && (
          <div className="rounded-[6px] border border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[var(--warning-bg)] p-3 space-y-2.5">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--text-1)]">
              <Wallet size={13} className="text-[var(--warning)]" />
              {t.envelopeSuggestTitle}
            </div>
            {linkSuggestions.map(s => (
              <div key={s.expenseId} className="flex items-center justify-between gap-2">
                <span className="text-[11px] leading-snug text-[var(--text-2)] min-w-0">
                  {t.envelopeSuggestText
                    .replace('{name}', s.expenseName)
                    .replace('{amount}', formatCurrency(s.spent))
                    .replace('{category}', t.categoryLabels[s.category])}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => linkExpenseToCategory(s.expenseId, s.category)}
                    className="px-2.5 py-1 rounded-[4px] text-[11px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-opacity"
                  >
                    {t.envelopeSuggestLink}
                  </button>
                  <button
                    onClick={() => dismissLinkSuggestion(s.expenseId)}
                    className="px-2 py-1 rounded-[4px] text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors"
                  >
                    {t.envelopeSuggestDismiss}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {!readOnly && recurringSuggestions.length > 0 && (
          <div className="rounded-[6px] border border-[color-mix(in_srgb,var(--accent)_35%,transparent)] bg-[var(--accent-bg)] p-3 space-y-2.5">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--text-1)]">
              <Repeat size={13} className="text-[var(--accent)]" />
              {t.recurringSuggestTitle}
            </div>
            {recurringSuggestions.slice(0, 4).map(s => (
              <div key={s.key} className="flex items-center justify-between gap-2">
                <span className="text-[11px] leading-snug text-[var(--text-2)] min-w-0">
                  {t.recurringSuggestText
                    .replace('{name}', s.label)
                    .replace('{amount}', formatCurrency(s.amount))
                    .replace('{months}', s.months.toString())}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => makeFixedFromRecurring(s)}
                    className="px-2.5 py-1 rounded-[4px] text-[11px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-opacity"
                  >
                    {t.recurringSuggestAction}
                  </button>
                  <button
                    onClick={() => dismissRecurringSuggestion(s.key)}
                    className="px-2 py-1 rounded-[4px] text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors"
                  >
                    {t.envelopeSuggestDismiss}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div>
          {spendGroups.map((g) => renderGroup(g))}
          <div className="pt-5 flex justify-between items-baseline">
            <SectionLabel>{t.aggregate}</SectionLabel>
            <span className="text-xl font-bold font-mono text-[var(--text-1)]">{formatCurrency(total)}</span>
          </div>
          {planPaydown > 0 && (
            <div className="flex justify-between items-baseline text-[12px]" style={{ color: 'var(--text-3)' }}>
              <span>{t.budgetPage.planPaydownAsSaving}</span>
              <span className="font-mono">{formatCurrency(planPaydown)}</span>
            </div>
          )}
          {debtService.show && (
            <div className="flex justify-between items-baseline text-[12px]" style={{ color: 'var(--text-3)' }}>
              <span className="flex flex-col">
                {t.debtServiceMonthly}
                {debtService.paymentUnknown && <span style={{ color: 'var(--warning)' }}>{t.debtServiceUnknown}</span>}
              </span>
              <span className="font-mono">{formatCurrency(debtService.total)}</span>
            </div>
          )}
        </div>
      </Card>
      {/* Portals: they add nothing to the page's grid. */}
      {expenseDialog && (
        <ExpenseDialog
          expense={expenseDialog.editing}
          onSave={saveExpense}
          onClose={() => setExpenseDialog(null)}
        />
      )}
      {pendingDelete && (
        <ConfirmModal
          title={t.confirmDelete}
          message={t.confirmDeleteExpenseMsg}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </>
  );
}
