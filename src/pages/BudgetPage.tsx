import React, { useState, useMemo, lazy, Suspense } from 'react';
import { Link } from 'react-router';
import {
  PlusCircle,
  Trash2,
  Edit2,
  FileUp,
  Info,
  X,
  ArrowLeftRight,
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
import FunBudget from '../components/FunBudget';
import PayslipImportModal from '../components/PayslipImportModal';
import { format, isSameMonth, startOfMonth } from 'date-fns';
import { useFinance, type DailyTransaction, type Saving } from '../context/FinanceContext';
import EditModal, { type ModalField } from '../components/EditModal';
import SavingDialog from '../components/SavingDialog';
import EditTransactionModal from '../components/EditTransactionModal';
import { parsePositiveNumber } from '../lib/validators';
import { FixedExpensesCard } from './budget/FixedExpensesCard';
import { expenseColor } from './budget/expenseColor';
import { TransactionLog } from './budget/TransactionLog';
import { suggestTransferRules } from '../lib/transferSuggestions';
import { RULES_ANCHOR } from '../components/CategoryRules';
import { savingsRateStatus, targetRateOfIncome, planSavingsRateSeries, isPercentSavings, isRestSavings } from '../lib/savingsRate';
import { estimatedMonthIncome } from '../lib/netIncome';
import { lastNMonthKeys, isBeforePayday } from '../lib/date';
import { formatSignedPct } from '../lib/format';
import { incomeDiffPct, isIncomeOverrideStale } from '../lib/income';
import { incomeEditValue, outlayIncomeCut, withPayslipIncomes, withoutOutlays } from '../lib/outlays';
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
import { dateFnsLocale } from '../i18n/locale';

// Recharts (~150 KB gz) is lazy-loaded so it stays off the first-paint critical
// path of the default (Budget) route; it's precached after the first visit.
const SavingsRateChart = lazy(() => import('../components/charts/SavingsRateChart'));
const SpendingHeatmap = lazy(() => import('../components/charts/SpendingHeatmap'));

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

interface ModalConfig {
  title: string;
  fields: ModalField[];
  onSave: (values: Record<string, string>) => void;
  error?: string;
  header?: React.ReactNode;
}

interface PendingDelete {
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
    viewFixedExpenses,
    savings, setSavings, viewSavings, goals, balanceSnapshots,
    assets,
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

  // The page's "Faste kostnader", shared by the stat card, the fixed-expenses
  // card and the savings target. Savings are not in the list; a debt or mortgage
  // payment is. The exception is the paydown the savings allocation set up: extra
  // principal is saving, so the figure leaves it out, as the plan pills do, while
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

  const removeSaving = (id: string, name: string) => {
    setPendingDelete({ id, name });
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    setSavings(savings.filter(sv => sv.id !== pendingDelete.id));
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
        <FixedExpensesCard readOnly={isPast} total={spendFixedTotal} />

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
            {/* A settled outlay shows only the user's own share there: edit the stored row. */}
            <CategoryBreakdown onEditTransaction={(tx) => setEditingTx(allTransactions.find((x) => x.id === tx.id) ?? tx)} />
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
