import React, { useState, useRef, useEffect, useMemo } from 'react';
import { format, isSameMonth } from 'date-fns';
import { PlusCircle, Trash2, Edit2, Download, ChevronDown, Wallet, X, ArrowLeftRight, Flag, Briefcase, Search, CheckSquare, Square, ListChecks, Clock, CreditCard, ArrowRight } from 'lucide-react';
import { useFinance, type TransactionTemplate, type DailyTransaction } from '../../context/FinanceContext';
import EditModal, { type ModalField } from '../../components/EditModal';
import EditTransactionModal from '../../components/EditTransactionModal';
import { counterpartyFields, readCounterparty } from '../../components/counterpartyFields';
import ConfirmModal from '../../components/ConfirmModal';
import { AccountBadge } from '../../components/AccountBadge';
import { Card } from '../../components/ui/Card';
import { SectionLabel } from '../../components/ui/SectionLabel';
import { accountGroupKey, savingsAccountNumbers } from '../../lib/account';
import { cardPayments } from '../../lib/cardBills';
import { txDisplayName } from '../../lib/labelRules';
import { buildMatchHaystack, normalizeMatchText } from '../../lib/text';
import { parsePositiveNumber } from '../../lib/validators';
import { categoryMeta, isCategoryKey, CATEGORIES, type CategoryKey } from '../../lib/categories';
import { envelopeKeyForTx } from '../../lib/envelopes';
import { sumLedgerSpent, endPeriodBalance } from '../../lib/spentTotals';
import { downloadBlob } from '../../lib/download';
import { isOneOff, isOutlay, oneOffSpend } from '../../lib/segments';
import { outlayOwnShare } from '../../lib/outlays';
import { CHART } from '../../lib/chartColors';
import { dateFnsLocale } from '../../i18n/locale';

// Old-money category roles, sourced from the shared CHART token mirror (recharts
// sets these as SVG attributes, which do not resolve CSS var()). Restricted to
// the 4 category hues + neutrals; no brass (reserved) and no decorative rainbow.
const CHART_COLORS = [
  CHART.teal,
  CHART.slate,
  CHART.forest,
  CHART.rust,
  CHART.forestLight,
  CHART.other, // → "Annet"
];

function getCategoryColor(category: string): string {
  let hash = 0;
  for (let i = 0; i < category.length; i++) {
    hash = ((hash << 5) - hash) + category.charCodeAt(i);
    hash |= 0;
  }
  return CHART_COLORS[Math.abs(hash) % CHART_COLORS.length];
}

// Colour for a category value: the canonical taxonomy colour for known keys,
// else the hash-derived fallback for legacy/custom free-text labels.
function catColor(category: string): string {
  return categoryMeta(category)?.color ?? getCategoryColor(category);
}

// Session-local memory of the last category/kind used when adding a transaction,
// so repeated manual entries don't reset to a blank expense every time. Module
// scope keeps it across route changes within a session; intentionally not
// persisted (resets on reload).
let lastAddDefaults: { category: string; kind: 'income' | 'expense' } = { category: '', kind: 'expense' };

/** How many other months a search links to. */
const MAX_OTHER_MONTHS = 6;

/** A CSV field in double quotes, with inner quotes doubled (RFC 4180). */
const csvQuote = (s: string) => `"${s.replace(/"/g, '""')}"`;

type ModalConfig = Omit<React.ComponentProps<typeof EditModal>, 'onCancel'>;
type Undo = { message: string; onUndo: () => void };

/**
 * The Budget page's transaction log ("Forbrukslogg"): the day-by-day ledger
 * with add, edit, delete, search, bulk select and CSV export, plus the mobile
 * quick-add button. Undo goes through the page's single toast via `setUndo`.
 */
export function TransactionLog({ setUndo }: { setUndo: (undo: Undo | null) => void }) {
  const {
    t, lang, currentMonth, setCurrentMonth, dailyData, dailyTransactions, setDailyTransactions, recurringTemplates, setRecurringTemplates,
    reconciliation, fixedExpenses, accountLabels, accountFilter, internalTransferIds, labelRules, formatCurrency, savings, assets,
  } = useFinance();
  const [modal, setModal] = useState<ModalConfig | null>(null);
  const openModal = (config: ModalConfig) => setModal(config);
  const closeModal = () => setModal(null);
  const [logOpen, setLogOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  // Latest transactions, so a queued undo or an open modal's save writes over
  // current state rather than the (stale) array captured when it was created.
  const txRef = useRef(dailyTransactions);
  useEffect(() => { txRef.current = dailyTransactions; });
  // Latest templates, kept in a ref so the add-transaction modal (a captured
  // closure) can create/delete templates and re-open with a fresh chip list.
  const templatesRef = useRef(recurringTemplates);
  useEffect(() => { templatesRef.current = recurringTemplates; });
  const kindField = (value: 'income' | 'expense'): ModalField => ({
    key: 'kind', label: t.txKind, type: 'select', value,
    options: [
      { value: 'expense', label: t.txExpense },
      { value: 'income', label: t.txIncome },
    ],
  });

  // Canonical categories for the transaction dropdown (income is set by `kind`,
  // not chosen here). Blank = uncategorized → the auto-categorizer fills it.
  const categoryOptions = [
    { value: '', label: t.uncategorized },
    ...CATEGORIES.filter(c => c.key !== 'income').map(c => ({ value: c.key, label: t.categoryLabels[c.key] })),
  ];

  // --- Daily Transactions ---
  const addDailyTransaction = (dateStr: string, prefill?: Partial<TransactionTemplate>) => {
    // Plain "add" reuses the last category/kind (session-local); a template
    // prefill takes precedence over the remembered defaults.
    const defaultCategory = prefill?.category ?? lastAddDefaults.category;
    const defaultKind = prefill ? 'expense' : lastAddDefaults.kind;
    const templates = templatesRef.current;
    // Quick-pick chips for saved templates (rent split, cash allowance, …):
    // apply one to prefill the form, or delete it with the ×. The ref is bumped
    // synchronously on delete so the re-opened modal drops the removed chip.
    const templateHeader = templates.length > 0 ? (
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-[var(--text-2)] uppercase tracking-wide">{t.budgetPage.savedTemplates}</div>
        <div className="flex flex-wrap gap-1.5">
          {templates.map(tpl => (
            <span key={tpl.id} className="inline-flex items-center rounded-[4px] border border-[var(--border)] overflow-hidden">
              <button
                type="button"
                onClick={() => addDailyTransaction(dateStr, tpl)}
                className="px-2 py-1 text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--bg-raised)] transition-colors"
              >
                {tpl.description} · {formatCurrency(tpl.amount)}
              </button>
              <button
                type="button"
                aria-label={`${t.delete} — ${tpl.description}`}
                onClick={() => {
                  const next = templatesRef.current.filter(x => x.id !== tpl.id);
                  templatesRef.current = next;
                  setRecurringTemplates(next);
                  addDailyTransaction(dateStr, prefill);
                }}
                className="px-1.5 py-1 text-[var(--text-3)] hover:text-[var(--negative)] border-l border-[var(--border)] transition-colors"
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      </div>
    ) : undefined;
    openModal({
      title: format(new Date(dateStr + 'T00:00:00'), 'dd.MM.yyyy'),
      header: templateHeader,
      fields: [
        { key: 'description', label: t.transactionDetails, type: 'text', value: prefill?.description ?? '', placeholder: t.budgetPage.transactionPlaceholder },
        { key: 'amount', label: t.impact, type: 'number', value: prefill?.amount?.toString() ?? '', placeholder: '0' },
        { key: 'category', label: t.category, type: 'select', value: defaultCategory, options: categoryOptions },
        kindField(defaultKind),
        ...counterpartyFields(t, savingsAccountNumbers(savings, assets.savingsAccounts ?? [])),
        { key: 'saveTemplate', label: t.budgetPage.saveAsTemplate, type: 'checkbox', value: 'false', hint: t.budgetPage.saveAsTemplateHint },
      ],
      onSave: (vals) => {
        const amount = parsePositiveNumber(vals.amount, lang);
        const counterparty = readCounterparty(vals);
        if (counterparty === null) {
          setModal(prev => prev ? { ...prev, error: t.savingDialog.accountNumberInvalid } : null);
        } else if (vals.description.trim() && amount !== null) {
          const kind = vals.kind === 'income' ? 'income' : 'expense';
          lastAddDefaults = { category: vals.category.trim(), kind };
          setDailyTransactions([...txRef.current, {
            id: crypto.randomUUID(),
            date: dateStr,
            description: vals.description.trim(),
            amount,
            category: vals.category.trim() || undefined,
            categorySource: vals.category.trim() ? 'manual' : undefined,
            kind,
            ...(counterparty ? { counterpartyAccountNumber: counterparty } : {}),
          }]);
          if (vals.saveTemplate === 'true') {
            const next = [...templatesRef.current, {
              id: crypto.randomUUID(),
              description: vals.description.trim(),
              amount,
              category: vals.category.trim() || undefined,
            }];
            templatesRef.current = next;
            setRecurringTemplates(next);
          }
          closeModal();
        } else {
          setModal(prev => prev ? { ...prev, error: !vals.description.trim() ? t.transactionDetails + t.validation.requiredSuffix : t.impact + t.validation.positiveAmountSuffix } : null);
        }
      },
    });
  };

  // Editing a transaction is delegated to the shared EditTransactionModal so the
  // Budget ledger and the Dashboard recent list behave identically.
  const [editingTx, setEditingTx] = useState<DailyTransaction | null>(null);

  // Routine deletes use undo (not a confirm): remove immediately and offer a
  // brief window to bring the item back via the toast.
  const removeDailyTransaction = (id: string) => {
    const tx = dailyTransactions.find(t => t.id === id);
    if (!tx) return;
    setDailyTransactions(dailyTransactions.filter(t => t.id !== id));
    setUndo({
      message: t.budgetPage.txDeleted,
      onUndo: () => { setDailyTransactions([...txRef.current, tx]); setUndo(null); },
    });
  };
  // --- CSV Export ---
  // scope 'month' exports just the selected month; 'all' exports the full ledger
  // history (every recorded transaction), sorted oldest-first either way.
  const exportCSV = (scope: 'month' | 'all' = 'month') => {
    const monthStr = format(currentMonth, 'yyyy-MM');
    const source = scope === 'all' ? dailyTransactions : dailyTransactions.filter(tx => tx.date.startsWith(monthStr));
    const sorted = [...source].sort((a, b) => a.date.localeCompare(b.date));

    const header = ['Date', 'Day', 'Description', 'Category', 'Amount'];
    const rows = sorted.map(tx => {
      const date = new Date(tx.date + 'T00:00:00');
      return [
        tx.date,
        t.days[date.getDay()],
        csvQuote(txDisplayName(tx, labelRules)),
        tx.category ? csvQuote(isCategoryKey(tx.category) ? t.categoryLabels[tx.category] : tx.category) : '',
        tx.amount.toString(),
      ];
    });

    const csv = [header, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, scope === 'all' ? 'budget-all.csv' : `budget-${monthStr}.csv`);
  };

  // Raw ledger total (envelope-covered included) — the Dashboard deliberately
  // shows discretionary spend instead; see src/lib/spentTotals.ts.
  const totalSpentThisMonth = sumLedgerSpent(dailyData);
  const endBalance = endPeriodBalance(dailyData);
  // One-offs sit outside the running balance; shown as their own line under it.
  const oneOffThisMonth = oneOffSpend(dailyData.flatMap(d => d.transactions).filter(tx => !internalTransferIds.has(tx.id)));

  // The linked fixed-expense name covering a transaction's category, if any — used
  // to tag drawn-down transactions in the log so it's clear why they don't move the
  // daily balance. Returns undefined for income and non-enveloped spend.
  const envelopeNameFor = (tx: DailyTransaction): string | undefined => {
    const key = envelopeKeyForTx(tx, reconciliation);
    if (!key) return undefined;
    const env = key.startsWith('exp:')
      ? reconciliation.byExpenseId.get(key.slice(4))
      : reconciliation.byCategory.get(key as CategoryKey);
    if (!env) return undefined;
    return env.name ?? fixedExpenses.find(e => e.id === env.expenseIds[0])?.name;
  };

  // What an outlay row counts as: nothing, or the part the employer did not pay back.
  const outlayTitleFor = (tx: DailyTransaction): string | undefined => {
    if (!isOutlay(tx)) return undefined;
    if (tx.kind === 'income') return t.budgetPage.outlayRefundLedger;
    const own = outlayOwnShare(tx);
    return own > 0 ? t.budgetPage.outlayOwnShareLedger.replace('{amount}', formatCurrency(own)) : t.budgetPage.outlayLedger;
  };

  // Ledger honors the account filter (transfers stay visible but marked, so the
  // log remains a faithful record of what moved).
  const accountMatch = (tx: DailyTransaction) =>
    accountFilter == null || accountGroupKey(tx, accountLabels) === accountFilter;

  // Free-text ledger search over merchant + description + display label + amount.
  // Empty query matches everything; otherwise a case-insensitive substring test.
  const query = normalizeMatchText(search);
  const searchMatch = (tx: DailyTransaction) => {
    if (!query) return true;
    const hay = `${buildMatchHaystack(tx.merchant, tx.description)}${normalizeMatchText(txDisplayName(tx, labelRules))} ${tx.amount} `;
    return hay.includes(query);
  };
  // A paid card bill is one row: the payment out stands for both, and the row on
  // the card is left out. When rows are selected both show, so each can be changed.
  const cardPaid = useMemo(() => cardPayments(dailyTransactions, internalTransferIds), [dailyTransactions, internalTransferIds]);
  const cardLegs = useMemo(() => new Set([...cardPaid.values()].map(tx => tx.id)), [cardPaid]);
  const cardRowFor = (tx: DailyTransaction) => (selectMode ? undefined : cardPaid.get(tx.id));
  const rowMatch = (tx: DailyTransaction) => {
    if (!selectMode && cardLegs.has(tx.id)) return false;
    const onCard = cardRowFor(tx);
    if (!onCard) return accountMatch(tx) && searchMatch(tx);
    return (accountMatch(tx) || accountMatch(onCard))
      && (searchMatch(tx) || searchMatch(onCard) || normalizeMatchText(t.budgetPage.cardPayment).includes(query));
  };
  // When searching, drop days with no matching rows so results read as a list.
  const ledgerDays = query ? dailyData.filter(day => day.transactions.some(rowMatch)) : dailyData;
  const searchCount = query
    ? ledgerDays.reduce((n, day) => n + day.transactions.filter(rowMatch).length, 0)
    : 0;

  // The log shows one month. Tell where else the text is found, newest month first.
  const monthHits = new Map<string, number>();
  for (const tx of query ? dailyTransactions : []) {
    const month = tx.date.slice(0, 7);
    if (month !== format(currentMonth, 'yyyy-MM') && rowMatch(tx)) monthHits.set(month, (monthHits.get(month) ?? 0) + 1);
  }
  const otherMonths = [...monthHits].sort((a, b) => b[0].localeCompare(a[0])).slice(0, MAX_OTHER_MONTHS);

  // --- Bulk select / recategorize / delete ---
  const toggleSelect = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); };
  const bulkSetCategory = () => openModal({
    title: t.budgetPage.bulkCategoryTitle,
    fields: [{ key: 'category', label: t.category, type: 'select', value: '', options: categoryOptions }],
    onSave: (vals) => {
      const cat = vals.category.trim();
      setDailyTransactions(txRef.current.map(tx => selected.has(tx.id)
        ? { ...tx, category: cat || undefined, categorySource: cat ? 'manual' : undefined }
        : tx));
      closeModal();
      exitSelect();
    },
  });
  const confirmBulkDelete = () => {
    setDailyTransactions(dailyTransactions.filter(tx => !selected.has(tx.id)));
    setBulkDeleteOpen(false);
    exitSelect();
  };


  const today = new Date();
  const isCurrentMonth = isSameMonth(currentMonth, today);

  return (
    <>
      {/* Daily Tracker */}
      <Card padding="none" className="overflow-hidden">
        <div className={`px-5 py-4 md:px-7 md:py-5 flex items-center justify-between ${logOpen ? 'border-b border-[var(--border)]' : ''}`}>
          <h2 className="min-w-0">
            <button
              onClick={() => setLogOpen(o => !o)}
              aria-expanded={logOpen}
              className="flex items-center gap-2 min-w-0 group"
            >
              <ChevronDown
                size={15}
                className="text-[var(--text-2)] transition-transform group-hover:text-[var(--text-1)]"
                style={{ transform: logOpen ? 'rotate(0deg)' : 'rotate(-90deg)' }}
              />
              <SectionLabel>{t.operationalLog}</SectionLabel>
            </button>
          </h2>
          <div className="flex items-center gap-2">
            {logOpen && totalSpentThisMonth > 0 && (
              <button
                onClick={() => selectMode ? exitSelect() : setSelectMode(true)}
                aria-pressed={selectMode}
                className={`flex items-center gap-1.5 text-[11px] font-medium transition-colors px-2 py-1 rounded-lg hover:bg-[var(--bg-elev)] ${selectMode ? 'text-[var(--accent)]' : 'text-[var(--text-2)] hover:text-[var(--text-1)]'}`}
              >
                <ListChecks size={13} />
                <span className="hidden sm:inline">{selectMode ? t.budgetPage.selectDone : t.budgetPage.selectButton}</span>
              </button>
            )}
            {logOpen && totalSpentThisMonth > 0 && (
              <button
                onClick={() => exportCSV('month')}
                aria-label={t.exportCSV}
                className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors px-2 py-1 rounded-lg hover:bg-[var(--bg-elev)]"
              >
                <Download size={13} />
                <span className="hidden sm:inline">{t.exportCSV}</span>
              </button>
            )}
            {logOpen && dailyTransactions.length > 0 && (
              <button
                onClick={() => exportCSV('all')}
                aria-label={t.exportCSVAll}
                className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors px-2 py-1 rounded-lg hover:bg-[var(--bg-elev)]"
              >
                <Download size={13} />
                <span className="hidden sm:inline">{t.exportCSVAll}</span>
              </button>
            )}
          </div>
        </div>

        {logOpen && (<>
        {/* Search */}
        <div className="px-4 py-3 md:px-7 md:py-4 border-b border-[var(--border)]">
          <div className="relative max-w-sm">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-3)] pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.budgetPage.searchPlaceholder}
              aria-label={t.budgetPage.searchLabel}
              className="w-full h-8 pl-8 pr-8 rounded-[6px] text-[13px] border"
              style={{ background: 'var(--bg-raised)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={t.budgetPage.searchClear}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-3)] hover:text-[var(--text-1)] transition-colors"
              >
                <X size={14} />
              </button>
            )}
          </div>
          {query && (
            <p className="mt-2 text-[11px] text-[var(--text-3)]">
              {t.budgetPage.searchResults.replace('{count}', searchCount.toString())}
            </p>
          )}
          {otherMonths.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-2)' }}>
              <span>{t.budgetPage.searchOtherMonths}</span>
              {otherMonths.map(([month, count]) => (
                <button
                  key={month}
                  type="button"
                  onClick={() => setCurrentMonth(new Date(`${month}-01T00:00:00`))}
                  className="px-2.5 py-1.5 rounded-[6px] border border-[var(--border)] text-[var(--accent)] hover:border-[var(--accent)] transition-colors"
                >
                  {format(new Date(`${month}-01T00:00:00`), 'MMM yyyy', { locale: dateFnsLocale(lang) })} ({count})
                </button>
              ))}
            </div>
          )}
        </div>

        {query && ledgerDays.length === 0 && (
          <div className="px-4 py-8 md:px-7 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
            {t.budgetPage.searchNoResults}
          </div>
        )}

        {/* Mobile */}
        <div className="md:hidden divide-y divide-[var(--border)]">
          {ledgerDays.map((day) => (
            <div key={day.dateStr} className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[13px] font-semibold font-mono text-[var(--text-1)]">
                    {format(day.date, 'dd.MM.yyyy')}
                  </span>
                  <span className="text-[11px] text-[var(--text-2)] ml-2">{t.days[day.date.getDay()]}</span>
                </div>
                <div className="flex items-center gap-2">
                  {day.spent > 0 && (
                    <span className="text-[12px] font-mono font-semibold text-[var(--negative)]">−{formatCurrency(day.spent)}</span>
                  )}
                  <span className={`text-[12px] font-mono font-bold px-2 py-0.5 rounded-md ${
                    day.balance >= 0
                      ? 'bg-[var(--positive-bg)] text-[var(--positive)]'
                      : 'bg-[var(--negative-bg)] text-[var(--negative)]'
                  }`}>
                    {formatCurrency(day.balance)}
                  </span>
                </div>
              </div>

              {day.transactions.filter(rowMatch).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {day.transactions.filter(rowMatch).map((tx) => {
                    const coveredBy = envelopeNameFor(tx);
                    const isTransfer = internalTransferIds.has(tx.id);
                    const onCard = cardRowFor(tx);
                    const isOneOffRow = isOneOff(tx);
                    const outlayTitle = outlayTitleFor(tx);
                    const isPending = Boolean(tx.pending);
                    const isSelected = selected.has(tx.id);
                    return (
                    <span key={tx.id} title={isPending ? t.budgetPage.pending : onCard ? t.budgetPage.cardPaymentHint : isTransfer ? t.budgetPage.internalTransfer : isOneOffRow ? t.budgetPage.oneOff : outlayTitle ?? (coveredBy ? t.envelopeCovered.replace('{name}', coveredBy) : undefined)} className={`inline-flex items-center gap-1.5 bg-[var(--bg-raised)] border px-2.5 py-1 rounded-lg text-[12px] font-medium text-[var(--text-1)] ${isSelected ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border)]'} ${isTransfer || isOneOffRow || outlayTitle || isPending ? 'opacity-60' : ''}`}>
                      {selectMode && (
                        <button type="button" onClick={() => toggleSelect(tx.id)} aria-label={txDisplayName(tx, labelRules)} aria-pressed={isSelected} className="text-[var(--accent)] shrink-0">
                          {isSelected ? <CheckSquare size={13} /> : <Square size={13} className="text-[var(--text-3)]" />}
                        </button>
                      )}
                      {onCard && <CreditCard size={13} className="text-[var(--text-3)] shrink-0" aria-hidden />}
                      {tx.category && !onCard && (
                        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: catColor(tx.category) }} />
                      )}
                      <span>{onCard ? t.budgetPage.cardPayment : txDisplayName(tx, labelRules)}</span>
                      {isTransfer && !onCard && <ArrowLeftRight size={11} className="text-[var(--text-3)] shrink-0" aria-label={t.budgetPage.internalTransfer} />}
                      {isOneOffRow && !isTransfer && <Flag size={11} className="text-[var(--text-3)] shrink-0" aria-label={t.budgetPage.oneOff} />}
                      {outlayTitle && !isTransfer && <Briefcase size={11} className="text-[var(--text-3)] shrink-0" aria-label={outlayTitle} />}
                      {isPending && <Clock size={11} className="text-[var(--text-3)] shrink-0" aria-label={t.budgetPage.pending} />}
                      {!onCard && <AccountBadge tx={tx} size="xs" />}
                      {onCard && <><ArrowRight size={11} className="text-[var(--text-3)] shrink-0" aria-hidden /><AccountBadge tx={onCard} size="xs" /></>}
                      <span className={`font-mono ${coveredBy ? 'text-[var(--text-3)] line-through' : 'text-[var(--text-2)]'}`}>{formatCurrency(tx.amount)}</span>
                      {coveredBy && <Wallet size={11} className="text-[var(--accent)] shrink-0" aria-hidden />}
                      <button aria-label={`${t.edit} — ${tx.description}`} onClick={() => setEditingTx(tx)} className="text-[var(--text-2)] hover:text-[var(--accent)] p-1.5 -m-0.5">
                        <Edit2 size={11} />
                      </button>
                      {!onCard && <button aria-label={`${t.delete} — ${tx.description}`} onClick={() => removeDailyTransaction(tx.id)} className="text-[var(--text-2)] hover:text-[var(--negative)] p-1.5 -m-0.5">
                        <Trash2 size={11} />
                      </button>}
                    </span>
                    );
                  })}
                </div>
              )}

              {!query && (
                <button
                  onClick={() => addDailyTransaction(day.dateStr)}
                  className="flex items-center gap-1 text-[var(--accent)] text-[12px] font-medium"
                >
                  <PlusCircle size={13} strokeWidth={2} />
                  <span>{t.budgetPage.addShort}</span>
                </button>
              )}
            </div>
          ))}

          <div className="p-4 flex justify-between items-center bg-[var(--bg-raised)]">
            <SectionLabel>{t.endPeriodSurplus}</SectionLabel>
            <div className="text-right">
              <span className={`text-[15px] font-bold font-mono ${endBalance >= 0 ? 'text-[var(--accent)]' : 'text-[var(--negative)]'}`}>
                {formatCurrency(endBalance)}
              </span>
              {oneOffThisMonth > 0 && (
                <div className="text-[11px] font-mono text-[var(--text-3)] mt-0.5">{t.budgetPage.oneOffTotal.replace('{amount}', formatCurrency(oneOffThisMonth))}</div>
              )}
            </div>
          </div>
        </div>

        {/* Desktop */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[var(--bg-raised)] text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--text-2)]">
                <th scope="col" className="px-7 py-3.5">{t.timestamp}</th>
                <th scope="col" className="px-7 py-3.5">{t.transactionDetails}</th>
                <th scope="col" className="px-7 py-3.5 text-right">{t.impact}</th>
                <th scope="col" className="px-7 py-3.5 text-right">{t.runningBalance}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {ledgerDays.map((day) => (
                <tr key={day.dateStr} className="hover:bg-[var(--bg-raised)] transition-colors group">
                  <td className="px-7 py-4">
                    <div className="font-mono font-medium text-[13px] text-[var(--text-1)]">{format(day.date, 'dd.MM.yyyy')}</div>
                    <div className="text-[11px] text-[var(--text-2)] mt-0.5">{t.days[day.date.getDay()]}</div>
                  </td>
                  <td className="px-7 py-4">
                    <div className="flex flex-wrap gap-2">
                      {day.transactions.filter(rowMatch).map((tx) => {
                        const coveredBy = envelopeNameFor(tx);
                        const isTransfer = internalTransferIds.has(tx.id);
                        const onCard = cardRowFor(tx);
                        const isOneOffRow = isOneOff(tx);
                        const outlayTitle = outlayTitleFor(tx);
                        const isPending = Boolean(tx.pending);
                        const isSelected = selected.has(tx.id);
                        return (
                        <span key={tx.id} title={isPending ? t.budgetPage.pending : onCard ? t.budgetPage.cardPaymentHint : isTransfer ? t.budgetPage.internalTransfer : isOneOffRow ? t.budgetPage.oneOff : outlayTitle ?? (coveredBy ? t.envelopeCovered.replace('{name}', coveredBy) : undefined)} className={`inline-flex items-center gap-2 bg-[var(--bg-raised)] border px-3 py-1.5 rounded-lg text-[12px] font-medium text-[var(--text-1)] ${isSelected ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border)]'} ${isTransfer || isOneOffRow || outlayTitle || isPending ? 'opacity-60' : ''}`}>
                          {selectMode && (
                            <button type="button" onClick={() => toggleSelect(tx.id)} aria-label={txDisplayName(tx, labelRules)} aria-pressed={isSelected} className="text-[var(--accent)] shrink-0">
                              {isSelected ? <CheckSquare size={14} /> : <Square size={14} className="text-[var(--text-3)]" />}
                            </button>
                          )}
                          {onCard && <CreditCard size={14} className="text-[var(--text-3)] shrink-0" aria-hidden />}
                          {tx.category && !onCard && (
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: catColor(tx.category) }} />
                          )}
                          <span>{onCard ? t.budgetPage.cardPayment : txDisplayName(tx, labelRules)}</span>
                          {isTransfer && !onCard && <ArrowLeftRight size={11} className="text-[var(--text-3)] shrink-0" aria-label={t.budgetPage.internalTransfer} />}
                          {isOneOffRow && !isTransfer && <Flag size={11} className="text-[var(--text-3)] shrink-0" aria-label={t.budgetPage.oneOff} />}
                          {outlayTitle && !isTransfer && <Briefcase size={11} className="text-[var(--text-3)] shrink-0" aria-label={outlayTitle} />}
                          {isPending && <Clock size={11} className="text-[var(--text-3)] shrink-0" aria-label={t.budgetPage.pending} />}
                          <AccountBadge tx={tx} size="xs" />
                          {onCard && <><ArrowRight size={11} className="text-[var(--text-3)] shrink-0" aria-hidden /><AccountBadge tx={onCard} size="xs" /></>}
                          <span className={`font-mono ${coveredBy ? 'text-[var(--text-3)] line-through' : 'text-[var(--text-2)]'}`}>{formatCurrency(tx.amount)}</span>
                          {coveredBy && <Wallet size={11} className="text-[var(--accent)] shrink-0" aria-hidden />}
                          {tx.category && !onCard && (
                            <span className="text-[10px] text-[var(--text-2)] hidden lg:inline">{isCategoryKey(tx.category) ? t.categoryLabels[tx.category] : tx.category}</span>
                          )}
                          <button aria-label={`${t.edit} — ${tx.description}`} onClick={() => setEditingTx(tx)} className="text-[var(--text-2)] hover:text-[var(--accent)] transition-colors p-1.5 -m-0.5">
                            <Edit2 size={12} />
                          </button>
                          {!onCard && <button aria-label={`${t.delete} — ${tx.description}`} onClick={() => removeDailyTransaction(tx.id)} className="text-[var(--text-2)] hover:text-[var(--negative)] transition-colors p-1.5 -m-0.5">
                            <Trash2 size={12} />
                          </button>}
                        </span>
                        );
                      })}
                      {!query && (
                        <button
                          onClick={() => addDailyTransaction(day.dateStr)}
                          aria-label={t.add}
                          className="text-[var(--accent)] hover:opacity-70 p-1 transition-opacity"
                        >
                          <PlusCircle size={18} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-7 py-4 text-[13px] font-mono font-medium text-right">
                    {day.spent > 0 ? (
                      <span className="text-[var(--negative)]">−{formatCurrency(day.spent)}</span>
                    ) : (
                      <span className="text-[var(--text-2)]">—</span>
                    )}
                  </td>
                  <td className="px-7 py-4 text-right">
                    <span className={`text-[13px] font-mono font-bold px-2.5 py-1 rounded-md ${
                      day.balance >= 0
                        ? 'bg-[var(--positive-bg)] text-[var(--positive)]'
                        : 'bg-[var(--negative-bg)] text-[var(--negative)]'
                    }`}>
                      {formatCurrency(day.balance)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-[var(--bg-raised)] border-t border-[var(--border)]">
              <tr>
                <td colSpan={2} />
                <td className="px-7 py-5 text-right">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--text-2)]">{t.monthSpent}</div>
                  <div className="mt-1 font-mono font-medium text-[13px] text-[var(--text-2)]">
                    {totalSpentThisMonth > 0 ? `−${formatCurrency(totalSpentThisMonth)}` : '—'}
                  </div>
                  {oneOffThisMonth > 0 && (
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--text-3)]">{t.budgetPage.oneOffTotal.replace('{amount}', formatCurrency(oneOffThisMonth))}</div>
                  )}
                </td>
                <td className="px-7 py-5 text-right">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--text-2)]">{t.endPeriodSurplus}</div>
                  <span className={`mt-1 inline-block text-xl font-bold font-mono ${endBalance >= 0 ? 'text-[var(--accent)]' : 'text-[var(--negative)]'}`}>
                    {formatCurrency(endBalance)}
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        </>)}
      </Card>

      {/* The two fixed elements below sit inside the page's space-y list; mb-0
          stops its gap from lifting them off their bottom offset. */}
      {/* Quick-add FAB (mobile, current month): log today's spend without
          expanding and scrolling the tracker. Hidden while selecting rows. */}
      {isCurrentMonth && !selectMode && (
        <button
          onClick={() => addDailyTransaction(format(today, 'yyyy-MM-dd'))}
          aria-label={t.budgetPage.quickAddToday}
          className="mb-0 md:hidden fixed right-4 bottom-20 z-30 flex items-center justify-center w-14 h-14 rounded-full shadow-lg bg-[var(--forest)] hover:bg-[var(--forest-dim)] text-[var(--text)] transition-colors"
        >
          <PlusCircle size={24} strokeWidth={2} />
        </button>
      )}

      {/* Bulk-action bar — floats while rows are selected */}
      {selectMode && selected.size > 0 && (
        <div
          className="mb-0 fixed left-1/2 -translate-x-1/2 bottom-20 md:bottom-6 z-40 flex items-center gap-1 px-2 py-1.5 rounded-full border shadow-lg"
          style={{ background: 'var(--bg-card)', borderColor: 'var(--border)' }}
        >
          <span className="text-[12px] font-semibold px-2 text-[var(--text-1)]">
            {t.budgetPage.bulkSelected.replace('{count}', selected.size.toString())}
          </span>
          <button
            onClick={bulkSetCategory}
            className="text-[12px] font-medium px-2.5 py-1 rounded-full text-[var(--accent)] hover:bg-[var(--accent-bg)] transition-colors"
          >
            {t.budgetPage.bulkSetCategory}
          </button>
          <button
            onClick={() => setBulkDeleteOpen(true)}
            className="text-[12px] font-medium px-2.5 py-1 rounded-full text-[var(--negative)] hover:bg-[var(--negative-bg)] transition-colors"
          >
            {t.budgetPage.bulkDelete}
          </button>
          <button
            onClick={exitSelect}
            aria-label={t.budgetPage.bulkClear}
            className="p-1.5 rounded-full text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {bulkDeleteOpen && (
        <ConfirmModal
          title={t.confirmDelete}
          message={t.budgetPage.confirmBulkDeleteMsg.replace('{count}', selected.size.toString())}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={confirmBulkDelete}
          onCancel={() => setBulkDeleteOpen(false)}
        />
      )}

      {modal && <EditModal {...modal} onCancel={closeModal} />}
      {editingTx && <EditTransactionModal tx={editingTx} onClose={() => setEditingTx(null)} setUndo={setUndo} />}
    </>
  );
}
