import React, { useState, useMemo, lazy, Suspense } from 'react';
import { Link } from 'react-router';
import {
  PlusCircle,
  Trash2,
  Edit2,
  FileUp,
  Info,
  Wallet,
  X,
  ArrowLeftRight,
  Repeat,
  TrendingDown,
  Landmark,
  ArrowRight,
  PiggyBank,
  ShieldCheck,
  Home,
  TrendingUp,
  Target,
  type LucideIcon,
} from 'lucide-react';
import SmartRecommendations from '../components/SmartRecommendations';
import SpendVsPlan from '../components/SpendVsPlan';
import { debtServiceLine } from '../lib/debt';
import { debtsForMonth } from '../lib/snapshots';
import FunBudget from '../components/FunBudget';
import PayslipImportModal from '../components/PayslipImportModal';
import { format, isSameMonth, startOfMonth } from 'date-fns';
import { useFinance, type ExpenseType, type DailyTransaction, type FixedExpense, type Saving } from '../context/FinanceContext';
import EditModal, { type ModalField } from '../components/EditModal';
import ExpenseDialog from '../components/ExpenseDialog';
import SavingDialog from '../components/SavingDialog';
import EditTransactionModal from '../components/EditTransactionModal';
import { parsePositiveNumber } from '../lib/validators';
import { TransactionLog } from './budget/TransactionLog';
import { isCategoryKey } from '../lib/categories';
import { shareEnvelopeRollover, suggestEnvelopeLinks, type Envelope, type EnvelopeStatus } from '../lib/envelopes';
import { suggestTransferRules } from '../lib/transferSuggestions';
import { RULES_ANCHOR } from '../components/CategoryRules';
import { detectRecurring, type RecurringSuggestion } from '../lib/recurring';
import { normalizeMatchText } from '../lib/text';
import { savingsRateStatus, targetRateOfIncome, planSavingsRateSeries, isPercentSavings, isRestSavings } from '../lib/savingsRate';
import { estimatedMonthIncome } from '../lib/netIncome';
import { lastNMonthKeys, isBeforePayday, currentMonthKey } from '../lib/date';
import { formatSignedPct } from '../lib/format';
import { incomeDiffPct, isIncomeOverrideStale } from '../lib/income';
import { incomeEditValue, outlayIncomeCut, withPayslipIncomes } from '../lib/outlays';
import { withoutOutlays } from '../lib/segments';
import { savingRow, balanceAssetsForMonth, goalNamesLabel, type SavingRow, type SavingRowKind } from '../lib/savingRow';
import { CHART } from '../lib/chartColors';
import { CategoryBreakdown } from '../components/CategoryBreakdown';
import { OutlayBox } from '../components/OutlayBox';
import { ProgressBar } from '../components/ui/ProgressBar';
import { ChartSkeleton } from '../components/ui/Skeleton';
import BudgetDistributionChart from '../components/BudgetDistributionChart';
import CategoryTrendChart from '../components/charts/CategoryTrendChart';
import { CategoryBudgets } from '../components/CategoryBudgets';
import { MonthlyAccountSpend } from '../components/MonthlyAccountSpend';
import ConfirmModal from '../components/ConfirmModal';
import { ModalShell } from '../components/ui/ModalShell';
import { SavingsAllocationPanel } from '../components/SavingsAllocationPanel';
import { UndoToast } from '../components/ui/UndoToast';
import { StatCard } from '../components/ui/StatCard';
import { Card } from '../components/ui/Card';
import { SectionLabel } from '../components/ui/SectionLabel';
import { ProvenanceBadge } from '../components/ui/ProvenanceBadge';
import { provenanceOf } from '../lib/provenance';
import { DEFAULT_FIXED_EXPENSES } from '../lib/appDefaults';
import { dateFnsLocale } from '../i18n/locale';

// The starter expenses a new user gets, by id, with their example amounts.
const SEED_AMOUNTS = new Map(DEFAULT_FIXED_EXPENSES.map(e => [e.id, e.amount]));

// Recharts (~150 KB gz) is lazy-loaded so it stays off the first-paint critical
// path of the default (Budget) route; it's precached after the first visit.
const SavingsRateChart = lazy(() => import('../components/charts/SavingsRateChart'));
const SpendingHeatmap = lazy(() => import('../components/charts/SpendingHeatmap'));

// Fixed-expense type → role colour (matches the reference legend).
const EXPENSE_TYPE_COLOR: Record<ExpenseType, string> = {
  fixed: CHART.teal,        // recurring/structural
  variable: CHART.forest,   // variable spend
  subscription: CHART.slate, // subscriptions
  insurance: CHART.rust,    // insurance
};
const expenseColor = (type?: ExpenseType) => EXPENSE_TYPE_COLOR[type ?? 'fixed'];
// Money retained rather than spent. Not in the map above: a saving has no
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
      <ProgressBar pct={pct} heightClass="h-[3px]" color={color} />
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

interface ModalConfig {
  title: string;
  fields: ModalField[];
  onSave: (values: Record<string, string>) => void;
  error?: string;
  header?: React.ReactNode;
}

interface PendingDelete {
  type: 'expense' | 'saving';
  id: string;
  name: string;
}

const BudgetPage: React.FC = () => {
  const {
    t,
    lang,
    currentMonth,
    monthlyIncomes,
    storedMonthlyIncomes,
    payslips,
    setPayslip,
    removePayslip,
    setMonthlyIncomeForMonth,
    setCurrentMonth,
    clearMonthlyIncomeForMonth,
    derivedMonthlyIncome,
    derivedNetMonthlyFor, plannedDividends,
    taxCard,
    isMonthlyIncomeOverridden,
    effectiveIncome,
    averageIncome,
    incomeReminderDismissedMonth,
    dismissIncomeReminder,
    monthlyBudget,
    dailyBudget,
    totalFixedExpenses,
    savingsContributions,
    fixedExpenses,
    viewFixedExpenses,
    savings, setSavings, viewSavings, goals, balanceSnapshots,
    fixedExpensesFromSnapshot,
    setFixedExpenses,
    touched, markTouched,
    debts,
    savingsAllocations,
    assets,
    housingMode,
    reconciliation,
    dailyTransactions: allTransactions,
    transferRules,
    accountGroups,
    accountFilter,
    setAccountFilter,
    savingsTargetPercent,
    monthSavingsTargetPercent,
    planSavingsContributions, paydownPrincipal, planPaydown,
    payday,
    region,
    seasonalIncomeShape,
    formatCurrency,
    formatCurrencyShort,
    dismissedLinkSuggestions, dismissLinkSuggestion,
    dismissedRecurringSuggestions, dismissRecurringSuggestion,
    transferHintDismissed, dismissTransferHint,
  } = useFinance();

  // The suggestion detectors look at the user's own payments: outlays for the
  // employer are neither spending to budget nor transfers.
  const dailyTransactions = useMemo(() => withoutOutlays(allTransactions), [allTransactions]);
  // The stored incomes plus the payslip net of a payslip month with none, as the
  // budget reads them before the outlay cut.
  const payslipIncomes = useMemo(() => withPayslipIncomes(storedMonthlyIncomes, payslips), [storedMonthlyIncomes, payslips]);

  // Own-account transfers still counting as spend. The dismissal is persisted;
  // accepting a rule removes its suggestion for good, which is the other exit
  // from this banner.
  const transferSuggestions = useMemo(
    () => suggestTransferRules(dailyTransactions, transferRules),
    [dailyTransactions, transferRules],
  );

  // The savings target restated as a share of income, matching the rate the
  // banner and SavingsRateChart plot (the stored percent is a share of the savings base, income minus consumption).
  // The plan's, like the chart's line, so an adjusted month doesn't move it.
  const savingsTargetRate = useMemo(
    () => targetRateOfIncome({
      income: effectiveIncome,
      fixedTotal: totalFixedExpenses - savingsContributions,
      planContributions: planSavingsContributions,
      planPaydown,
      paydownPrincipal,
      targetPct: savingsTargetPercent,
    }),
    [effectiveIncome, totalFixedExpenses, savingsContributions, planSavingsContributions, planPaydown, paydownPrincipal, savingsTargetPercent],
  );

  // Trailing savings-rate health — flag when the last few months' rate has slipped
  // under the target (same inputs as SavingsRateChart so the banner and line agree).
  const savingsWarning = useMemo(() => {
    const months = lastNMonthKeys(currentMonth, 12);
    // The principal part of loan payments is kept, like a saving.
    const spendFixedTotal = totalFixedExpenses - savingsContributions - paydownPrincipal;
    // Plan-based, matching the chart it sits above: income and fixed expenses
    // only, no transactions.
    const rows = planSavingsRateSeries(months, monthlyIncomes, estimatedMonthIncome(derivedNetMonthlyFor, taxCard, region, seasonalIncomeShape, plannedDividends), spendFixedTotal);
    return savingsRateStatus(rows, savingsTargetRate);
  }, [currentMonth, monthlyIncomes, derivedNetMonthlyFor, plannedDividends, taxCard, totalFixedExpenses, savingsContributions, paydownPrincipal, savingsTargetRate, region, seasonalIncomeShape]);

  const [modal, setModal] = useState<ModalConfig | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  // The bank layer below the divider only has something to say once there are
  // transactions. Gated on the whole ledger (not the viewed month) so paging
  // between months doesn't make the section appear and vanish. With none, a slim
  // card advertises that bank sync exists — the feature is otherwise invisible.
  const hasTransactions = allTransactions.length > 0;

  const [payslipOpen, setPayslipOpen] = useState(false);
  const [undo, setUndo] = useState<{ message: string; onUndo: () => void } | null>(null);

  // Editing a transaction from the category breakdown (the log has its own).
  const [editingTx, setEditingTx] = useState<DailyTransaction | null>(null);

  const openModal = (config: ModalConfig) => setModal(config);
  const closeModal = () => setModal(null);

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
  // The exception is the paydown the savings allocation set up: extra principal
  // is saving, so "Faste kostnader" leaves it out, as the plan pills do, while
  // the list still shows its row (and says so under the total).
  const fixedListTotal = useMemo(
    () => viewFixedExpenses.reduce((sum, e) => sum + e.amount, 0),
    [viewFixedExpenses],
  );
  const spendFixedTotal = fixedListTotal - planPaydown;

  // The savings target in kroner, resolved the same way calcRecommendations does
  // it: a share of income minus CONSUMPTION (never of everything, or automating a
  // transfer would shrink the target it is measured against). Shown beside the
  // savings list, which is the one place it belongs. This month's target, so a
  // month adjusted to save less isn't shown as falling short of the plan. The
  // plan's own loan paydowns are saving, not consumption, so they are out of
  // `spendFixedTotal` and count as automated.
  const savingsTargetAmount = useMemo(
    () => Math.max(0, Math.round((effectiveIncome - spendFixedTotal) * (monthSavingsTargetPercent / 100))),
    [effectiveIncome, spendFixedTotal, monthSavingsTargetPercent],
  );
  const savingsAutomated = savingsContributions + planPaydown;
  const savingsProgressPct = savingsTargetAmount > 0
    ? (savingsAutomated / savingsTargetAmount) * 100
    : 0;
  const savingsRemaining = Math.max(0, savingsTargetAmount - savingsAutomated);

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

  // --- Validation helpers ---

  // Set (override) the selected month's income. Shared by the income stat card
  // and the "set this month's income" reminder banner.
  const editMonthlyIncome = () => openModal({
    title: t.monthlyIncome,
    // The stored figure, not the budget one: saving it unchanged keeps an imported
    // payslip's net, so the refunded-outlay cut still applies.
    fields: [{ key: 'income', label: t.editIncome, type: 'number', value: incomeEditValue(payslipIncomes, format(currentMonth, 'yyyy-MM'), effectiveIncome).toString() }],
    onSave: (vals) => {
      const n = parsePositiveNumber(vals.income, lang);
      if (n !== null) {
        setMonthlyIncomeForMonth(format(currentMonth, 'yyyy-MM'), n);
        closeModal();
      } else {
        setModal(prev => prev ? { ...prev, error: t.editAmount + t.validation.positiveAmountSuffix } : null);
      }
    },
  });

  // --- Fixed Expenses ---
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

  // --- Savings ---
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

  const removeFixedExpense = (id: string, name: string) => {
    setPendingDelete({ type: 'expense', id, name });
  };

  const removeSaving = (id: string, name: string) => {
    setPendingDelete({ type: 'saving', id, name });
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    if (pendingDelete.type === 'saving') setSavings(savings.filter(sv => sv.id !== pendingDelete.id));
    else setFixedExpenses(fixedExpenses.filter(e => e.id !== pendingDelete.id));
    setPendingDelete(null);
  };

  const removePayslipWithUndo = (key: string) => {
    const data = payslips[key];
    if (!data) return;
    removePayslip(key);
    setUndo({
      message: t.budgetPage.payslipRemoved,
      onUndo: () => { setPayslip(key, data); setUndo(null); },
    });
  };

  const dateLocale = dateFnsLocale(lang);
  const monthLabel = format(currentMonth, 'MMMM yyyy', { locale: dateLocale });
  const monthKey = format(currentMonth, 'yyyy-MM');
  const monthPayslip = payslips[monthKey];

  // Collision detector: unlinked fixed expenses that look like they double-count
  // with tracked spending (e.g. a "Mat" line while groceries also flow in as
  // transactions). Dismissals persist; linking resolves it for good.
  const dismissedLinks = useMemo(() => new Set(dismissedLinkSuggestions), [dismissedLinkSuggestions]);
  const linkSuggestions = useMemo(
    () => suggestEnvelopeLinks(fixedExpenses, dailyTransactions, monthKey).filter(s => !dismissedLinks.has(s.expenseId)),
    [fixedExpenses, dailyTransactions, monthKey, dismissedLinks],
  );
  const linkExpenseToCategory = (expenseId: string, category: string) =>
    setFixedExpenses(fixedExpenses.map(e => e.id === expenseId ? { ...e, category: isCategoryKey(category) ? category : undefined } : e));

  // Recurring-payment detector: a merchant charging a steady amount ~monthly that
  // isn't yet a fixed expense. One tap creates a matching fixed expense (as a
  // pattern envelope, so it draws down instead of double-counting). Dismissals persist.
  // Normalize dismissed keys too: suggestions are keyed by the normalized
  // merchant name, and dismissals stored before that normalization (e.g.
  // 'google*cloud') should keep suppressing the same merchant.
  const dismissedRecurring = useMemo(
    () => new Set(dismissedRecurringSuggestions.map((k) => normalizeMatchText(k))),
    [dismissedRecurringSuggestions],
  );
  const recurringSuggestions = useMemo(
    () => detectRecurring(dailyTransactions, fixedExpenses, monthKey).filter(s => !dismissedRecurring.has(s.key)),
    [dailyTransactions, fixedExpenses, monthKey, dismissedRecurring],
  );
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
  const today = new Date();
  const isCurrentMonth = isSameMonth(currentMonth, today);
  const isPast = currentMonth < startOfMonth(today);
  // Where the savings rows read their destination balances for this month.
  const savingsBalanceAssets = balanceAssetsForMonth(monthKey, format(today, 'yyyy-MM'), assets, balanceSnapshots);
  // Before payday on the current month, the paycheck hasn't landed — so nudges
  // that judge the month as incomplete (set-your-income, low savings rate) are
  // premature. See isBeforePayday for the exact rule.
  const beforePayday = isBeforePayday(payday, currentMonth, today);
  // Fixed-expense config is read-only when viewing a past month: the list shows
  // that month's recorded expenses (viewFixedExpenses), which editing live config
  // can't change. Transactions/income stay editable — they're dated timeline data.
  const expensesReadOnly = isPast;
  // A starter expense still on its example amount, never set by the user: flag it as a Default.
  const isDefaultSeed = (e: FixedExpense) => {
    const seed = SEED_AMOUNTS.get(e.id);
    return seed !== undefined && provenanceOf(e.amount, seed, `fixedExpenses.${e.id}.amount` in touched) === 'default';
  };
  const incomeDiff = incomeDiffPct(effectiveIncome, averageIncome);
  // Outlays refunded with this month's payslip, taken out of its net (src/lib/outlays.ts).
  const outlayCut = outlayIncomeCut(payslipIncomes, monthlyIncomes, monthKey);
  // Remind the user to set THIS month's income while it's still auto-calculated.
  // Only for the live month; dismissible, but the dismiss is keyed to the month
  // so it returns once a new month begins.
  // No income of its own, but a stored payslip: the budget uses the payslip net.
  const incomeFromPayslip = !isMonthlyIncomeOverridden && payslipIncomes[monthKey] !== undefined;
  const showIncomeReminder =
    isCurrentMonth && !isMonthlyIncomeOverridden && !incomeFromPayslip && incomeReminderDismissedMonth !== monthKey && !beforePayday;

  // Account scope, as a compact dropdown placed next to the analysis it filters.
  // Default is "all accounts"; only shown when there's more than one account.
  const accountFilterSelect = accountGroups.length > 1 ? (
    <select
      value={accountFilter ?? ''}
      onChange={(e) => setAccountFilter(e.target.value || null)}
      aria-label={t.budgetPage.accountFilterLabel}
      className="h-7 px-2 rounded-[6px] text-[12px] border max-w-[12rem]"
      style={{ background: 'var(--bg-raised)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
    >
      <option value="">{t.budgetPage.allAccounts}</option>
      {accountGroups.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
    </select>
  ) : null;

  // One category block (coloured edge + tinted header + its rows). Defined as a
  // closure rather than a child component so it keeps using the editing state,
  // envelope reconciliation and handlers above without threading ~15 props, and
  // can be rendered by BOTH the expenses table and the savings table below.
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
                {expensesReadOnly ? (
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
                  {expensesReadOnly ? (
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
                        onClick={() => removeFixedExpense(expense.id, expense.name)}
                        aria-label={`${t.delete} — ${expense.name}`}
                        className="text-[var(--text-2)] hover:text-[var(--negative)] sm:opacity-0 sm:group-hover:opacity-100 transition-all"
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              {expense.destinationKind && destinationLabelFor(expense) && (
                <div className="mt-1 pl-[15px] flex items-center gap-1 text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>
                  <span aria-hidden>→</span> {destinationLabelFor(expense)}
                </div>
              )}
              {showEnvelope && <EnvelopeBar envelope={envelope} formatCurrency={formatCurrency} labels={{ left: t.envelopeLeft, over: t.envelopeOver, carried: t.envelopeCarried }} />}
            </div>
            );
              })}
              </div>
            </div>
  );

  // The savings list. Its own renderer rather than a reuse of `renderGroup`:
  // a saving has no expense type to colour by, no envelope to reconcile, and its
  // destination is not an optional extra but the thing it IS — so the target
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
              {expensesReadOnly ? (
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
                {expensesReadOnly ? (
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
                      onClick={() => removeSaving(sv.id, sv.name)}
                      aria-label={`${t.delete} — ${sv.name}`}
                      className="text-[var(--text-2)] hover:text-[var(--negative)] sm:opacity-0 sm:group-hover:opacity-100 transition-all"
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
                  : t.budgetPage.savingsFollowsIncome.replace('{percent}', String(sv.percent))}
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
    // The bottom padding keeps the layout the page had when TransactionLog's
    // quick-add button (current month only) was its last child: the space-y gap
    // above that button, on every width. On mobile it keeps the last card clear
    // of the button.
    <div className={`space-y-6 md:space-y-7 ${isCurrentMonth ? 'pb-6 md:pb-7' : ''}`}>
      {/* Hero header */}
      <header className="max-w-4xl">
        <div className="flex items-center gap-2 flex-wrap mb-3">
          <span className="text-[12px] uppercase tracking-[0.16em] font-semibold" style={{ color: 'var(--accent)' }}>
            {monthLabel}
          </span>
          <span
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] text-[10px] font-semibold uppercase tracking-[0.1em]"
            style={{
              background: isCurrentMonth ? 'var(--positive-bg)' : isPast ? 'var(--surface-4)' : 'var(--violet-bg)',
              color: isCurrentMonth ? 'var(--positive)' : isPast ? 'var(--text-3)' : 'var(--violet)',
            }}
          >
            <span
              className="inline-block w-1.5 h-1.5 rounded-full"
              style={{ background: isCurrentMonth ? 'var(--positive)' : isPast ? 'var(--text-3)' : 'var(--violet)' }}
            />
            {isCurrentMonth ? t.viewingCurrent : isPast ? t.viewingPast : t.viewingFuture}
          </span>
          {!isCurrentMonth && (
            <button
              onClick={() => setCurrentMonth(startOfMonth(today))}
              className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-[4px] transition-colors"
              style={{ background: 'var(--accent-bg)', color: 'var(--accent)' }}
            >
              → {t.today}
            </button>
          )}
        </div>
        <h1 className="font-serif text-4xl md:text-6xl font-medium leading-[1.05] tracking-[-0.01em]">
          {t.budgetPage.heroTitlePre}<em className="font-serif italic" style={{ color: 'var(--brass)' }}>{t.budgetPage.heroTitleEm}</em>{t.budgetPage.heroTitlePost}
        </h1>
        <p className="mt-3 text-[15px] leading-[1.55] max-w-2xl" style={{ color: 'var(--text-2)' }}>
          {`${t.budgetPage.incomeIntro}${formatCurrency(effectiveIncome)}${averageIncome > 0 && Object.keys(monthlyIncomes).length > 1 ? ` (${formatSignedPct(incomeDiff, 1, '')}${t.budgetPage.vsAvgSuffix}` : ''}${t.budgetPage.incomeOutro}`}
        </p>
      </header>

      {/* Reminder: set this month's income while it's still auto-calculated */}
      {showIncomeReminder && (
        <div
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-[var(--radius-md)] border text-[13px]"
          style={{ background: 'var(--accent-bg)', borderColor: 'color-mix(in srgb, var(--accent) 30%, transparent)', color: 'var(--accent)' }}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Info size={15} className="shrink-0" />
            <span className="[overflow-wrap:anywhere]">{t.budgetPage.incomeReminder}</span>
          </span>
          <span className="shrink-0 flex items-center gap-1">
            <button
              type="button"
              onClick={editMonthlyIncome}
              className="font-semibold inline-flex items-center gap-1 transition-opacity hover:opacity-90"
            >
              {t.budgetPage.incomeReminderAction}
              <Edit2 size={13} />
            </button>
            <button
              type="button"
              onClick={() => dismissIncomeReminder(monthKey)}
              aria-label={t.budgetPage.incomeReminderDismiss}
              title={t.budgetPage.incomeReminderDismiss}
              className="ml-1 p-1 rounded-[6px] transition-opacity hover:opacity-70"
            >
              <X size={15} />
            </button>
          </span>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard
          dataTour="income"
          title={t.monthlyIncome}
          value={formatCurrency(effectiveIncome)}
          editLabel={`${t.edit} — ${t.monthlyIncome}`}
          sublabel={(
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span style={{ color: isMonthlyIncomeOverridden ? 'var(--warning)' : 'var(--positive)' }}>
                {isMonthlyIncomeOverridden ? t.salary.incomeOverride : incomeFromPayslip ? t.salary.incomeFromPayslip : t.salary.incomeAuto}
              </span>
              {isMonthlyIncomeOverridden && (
                <>
                  <span style={{ color: 'var(--text-3)' }}>·</span>
                  <span style={{ color: 'var(--text-3)' }}>
                    {isIncomeOverrideStale(storedMonthlyIncomes[monthKey], derivedMonthlyIncome)
                      ? `${t.budgetPage.overrideStaleLabel}: ${formatCurrency(derivedMonthlyIncome)}`
                      : t.budgetPage.overrideMatchesLabel}
                  </span>
                  <button
                    onClick={() => clearMonthlyIncomeForMonth(format(currentMonth, 'yyyy-MM'))}
                    className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded transition-colors"
                    style={{ color: 'var(--accent)', background: 'var(--accent-bg)' }}
                  >
                    {t.salary.incomeResetAuto}
                  </button>
                </>
              )}
              {outlayCut > 0 && (
                <>
                  <span style={{ color: 'var(--text-3)' }}>·</span>
                  <span style={{ color: 'var(--text-3)' }}>
                    {t.budgetPage.outlayIncomeCut.replace('{amount}', formatCurrency(outlayCut))}
                  </span>
                </>
              )}
              {!isMonthlyIncomeOverridden && !incomeFromPayslip && Object.keys(monthlyIncomes).length > 0 && (
                <>
                  <span style={{ color: 'var(--text-3)' }}>·</span>
                  <span style={{ color: 'var(--text-3)' }}>
                    {t.budgetPage.avgLabel}: {formatCurrency(averageIncome)}
                  </span>
                </>
              )}
              <button
                onClick={() => setPayslipOpen(true)}
                className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded transition-colors"
                style={{ color: 'var(--accent)', background: 'var(--accent-bg)' }}
              >
                <FileUp size={11} /> {t.salary.importPayslip.button}
              </button>
            </div>
          )}
          editable
          onEdit={editMonthlyIncome}
        />
        <StatCard title={t.monthlyBudget} value={formatCurrency(monthlyBudget)} accent />
        <StatCard title={t.dailyBudget} value={formatCurrency(dailyBudget)} />
        <StatCard title={t.fixedCosts} value={formatCurrency(spendFixedTotal)} />
      </div>

      {/* Imported payslip for this month */}
      {monthPayslip && (
        <Card padding="none" className="p-5 md:p-6">
          <div className="flex items-center justify-between pb-3 mb-3 border-b border-[var(--border)]">
            <div className="flex items-center gap-2">
              <FileUp size={14} className="text-[var(--text-2)]" />
              <h3 className="text-[13px] font-semibold text-[var(--text-1)]">{t.salary.importPayslip.savedTitle}</h3>
            </div>
            <button
              onClick={() => removePayslipWithUndo(monthKey)}
              className="text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--negative)] transition-colors"
            >
              {t.salary.importPayslip.remove}
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2">
            {([
              { label: t.salary.importPayslip.extraNet, value: monthPayslip.net },
              { label: t.salary.importPayslip.extraGross, value: monthPayslip.gross },
              { label: t.salary.importPayslip.extraTax, value: monthPayslip.tax },
              { label: t.salary.importPayslip.extraBase, value: monthPayslip.base },
              ...(monthPayslip.holidayPay != null
                ? [{ label: t.salary.importPayslip.extraHolidayPay, value: monthPayslip.holidayPay }]
                : []),
            ]).map(f => (
              <div key={f.label}>
                <div className="text-[10px] uppercase tracking-[0.1em] font-semibold" style={{ color: 'var(--text-3)' }}>{f.label}</div>
                <div className="text-[14px] font-mono tabular-nums text-[var(--text-1)]">{formatCurrency(f.value)}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <SmartRecommendations />

      {/* What leaves the account each month, split into the money that is spent
          and the money that is merely moved. Side by side: both are lists of the
          same shape, and neither deserves a quarter-width column. */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 md:gap-6 items-stretch">
        <Card data-tour="fixed-expenses" padding="none" className="lg:col-span-4 p-5 md:p-7 space-y-5">
          <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
            <SectionLabel>{t.fixedCosts}</SectionLabel>
            {!expensesReadOnly && (
              <button
                onClick={() => openExpenseDialog()}
                aria-label={`${t.add} — ${t.fixedCosts}`}
                className="text-[var(--accent)] hover:opacity-70 transition-opacity"
              >
                <PlusCircle size={18} strokeWidth={2} />
              </button>
            )}
          </div>
          {expensesReadOnly && (
            <p className="text-[11px] leading-snug" style={{ color: 'var(--text-3)' }}>
              {fixedExpensesFromSnapshot ? t.fixedExpensesRecorded : t.fixedExpensesNotRecorded}
            </p>
          )}
          {!expensesReadOnly && linkSuggestions.length > 0 && (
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
          {!expensesReadOnly && recurringSuggestions.length > 0 && (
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
              <span className="text-xl font-bold font-mono text-[var(--text-1)]">{formatCurrency(spendFixedTotal)}</span>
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

        {/* Distribution of the expenses to its left — plan-side, no transactions.
            It shows the same rows as the Faste utgifter table, for the month in view
            (see viewFixedExpenses), so the two always agree. Savings has its own table
            and its own slice in the plan breakdown. It takes the widest share because
            its readability is bound by width (name + amount + share on one line).
            The category/trend/budget charts that used to share this card moved
            below the divider, since they are transaction-derived. */}
        <Card padding="none" className="lg:col-span-5 p-5 md:p-7 flex flex-col gap-5">
          <SectionLabel className="pb-4 border-b border-[var(--border)]">
            {t.distributionAnalysis}
          </SectionLabel>
          <BudgetDistributionChart expenses={viewFixedExpenses} expenseColor={expenseColor} />
        </Card>

        {/* Saving — its own table, deliberately NOT part of the fixed-expense list.
            Money moved to a savings account, funds or BSU is retained, not spent,
            so it gets its own total and is excluded from "faste utgifter". Rows
            render through the same renderGroup as the expenses table. */}
        <Card padding="none" className="lg:col-span-3 p-5 md:p-7 space-y-5 flex flex-col">
          <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
            <SectionLabel>{t.budgetPage.savingsCardTitle}</SectionLabel>
            {!expensesReadOnly && (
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
              <span className="text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{Math.round(monthSavingsTargetPercent)} %</span>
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
            {!expensesReadOnly && (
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
      </div>

      <FunBudget />

      <TransactionLog setUndo={setUndo} />

      {/* Savings rate — plan-only: income, fixed expenses and the savings
          target. No transactions, so it belongs above the bank divider. */}
      <Card padding="none" className="p-5 md:p-7">
        <div className="pb-4 mb-2 border-b border-[var(--border)]">
          <SectionLabel>{t.charts.savingsRateTitle}</SectionLabel>
          <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{t.charts.savingsRateSub}</p>
        </div>
        {savingsWarning && savingsWarning.belowTarget && savingsWarning.months >= 2 && !beforePayday && (
          <div
            className="flex items-start gap-2 mb-3 px-3 py-2 rounded-[6px] text-[12px] leading-snug"
            style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}
            role="status"
          >
            <TrendingDown size={14} strokeWidth={2} className="shrink-0 mt-px" />
            <span>
              {t.budgetPage.savingsRateWarning
                .replace('{months}', String(savingsWarning.months))
                .replace('{rate}', String(savingsWarning.trailingRate))
                .replace('{target}', String(Math.round(savingsTargetRate)))}
            </span>
          </div>
        )}
        <div className="w-full h-[280px]">
          <Suspense fallback={<ChartSkeleton className="h-[280px] w-full" />}><SavingsRateChart /></Suspense>
        </div>
      </Card>

      {/* ────────────────────────────────────────────────────────────────
          Everything ABOVE this line is the budget: what you set and track
          yourself. It works with no bank connected at all. Everything BELOW
          is the bank-transaction layer — an optional add-on that must never
          change a number above it. */}
      <div className="pt-4">
        <div className="border-t-2 border-[var(--border)]" />
        <div className="mt-6 flex items-center gap-2">
          <Landmark size={15} className="text-[var(--text-2)]" />
          <SectionLabel>{t.budgetPage.bankSectionTitle}</SectionLabel>
        </div>
        <p className="mt-1.5 text-[12px] max-w-2xl" style={{ color: 'var(--text-3)' }}>
          {t.budgetPage.bankSectionIntro}
        </p>
      </div>

      {hasTransactions ? (<>
      <SpendVsPlan />

        {transferSuggestions.length > 0 && !transferHintDismissed && (
          <div
            className="flex items-start gap-2 mb-3 px-3 py-2 rounded-[6px] text-[12px] leading-snug"
            style={{ background: 'var(--surface-2)', color: 'var(--text-2)' }}
            role="status"
          >
            <ArrowLeftRight size={14} strokeWidth={2} className="shrink-0 mt-px" />
            <span className="flex-1">
              {t.budgetPage.transferSuggestBanner
                .replace('{count}', String(transferSuggestions.reduce((n, s) => n + s.txCount, 0)))
                .replace('{amount}', formatCurrency(transferSuggestions.reduce((n, s) => n + s.total, 0)))}
              {' '}
              <Link to={`/settings#${RULES_ANCHOR}`} className="underline" style={{ color: 'var(--accent)' }}>
                {t.budgetPage.transferSuggestBannerCta}
              </Link>
            </span>
            <button
              type="button"
              aria-label={t.dismiss}
              onClick={dismissTransferHint}
              className="shrink-0 text-[var(--text-3)] hover:text-[var(--text-1)] transition-colors"
            >
              <X size={13} />
            </button>
          </div>
        )}

      <Card padding="none" className="p-5 md:p-7 flex flex-col gap-5">
            {/* Category dashboard — spend per category with MoM + drill-in */}
            <div className="pt-2 pb-3 border-t border-[var(--border)] flex items-center justify-between gap-3">
              <SectionLabel>{t.spendingByCategory}</SectionLabel>
              {accountFilterSelect}
            </div>
            <CategoryBreakdown onEditTransaction={(tx) => setEditingTx(tx)} />
            {/* Outlays for the employer, waiting for their refund (src/lib/outlays.ts) */}
            <OutlayBox setUndo={setUndo} />

            {/* Multi-month spending trend by category */}
            <SectionLabel className="pt-5 pb-3 border-t border-[var(--border)]">
              {t.spendingTrend} · {t.trendMonths}
            </SectionLabel>
            <CategoryTrendChart />

            {/* Per-category monthly budgets */}
            <div className="pt-5 border-t border-[var(--border)]">
              <CategoryBudgets />
            </div>
      </Card>

      <MonthlyAccountSpend />

      {/* Savings rate + spending heatmap */}
      {/* Spending heatmap — transaction-derived, stays below the divider. */}
      <Card padding="none" className="p-5 md:p-7">
        <div className="pb-4 mb-4 border-b border-[var(--border)]">
          <SectionLabel>{t.charts.heatmapTitle}</SectionLabel>
          <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{t.charts.heatmapSub}</p>
        </div>
        {/* Cells are aspect-square in a 7-col grid, so their size tracks the
            container width. This card used to share a two-column row; full-width
            blew each day up to ~170px (a ~1000px tall card), so cap the grid. */}
        <div className="max-w-[560px]">
          <Suspense fallback={<ChartSkeleton className="h-[240px] w-full" />}><SpendingHeatmap /></Suspense>
        </div>
      </Card>
      </>) : (
        <Card padding="none" className="p-5 md:p-7">
          <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>
            {t.budgetPage.bankSectionEmpty}
          </p>
          <Link
            to="/settings"
            className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--accent)] hover:opacity-80 transition-opacity"
          >
            {t.budgetPage.bankSectionEmptyCta}
            <ArrowRight size={14} />
          </Link>
        </Card>
      )}

      {modal && <EditModal {...modal} onCancel={closeModal} />}
      {expenseDialog && (
        <ExpenseDialog
          expense={expenseDialog.editing}
          onSave={saveExpense}
          onClose={() => setExpenseDialog(null)}
        />
      )}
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
      {editingTx && <EditTransactionModal tx={editingTx} onClose={() => setEditingTx(null)} setUndo={setUndo} />}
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
      {payslipOpen && <PayslipImportModal onClose={() => setPayslipOpen(false)} />}
      {undo && (
        <UndoToast
          message={undo.message}
          undoLabel={t.budgetPage.undo}
          dismissLabel={t.dismiss}
          onUndo={undo.onUndo}
          onDismiss={() => setUndo(null)}
        />
      )}
    </div>
  );
};


export default BudgetPage;
