import { useState } from 'react';
import EditModal, { type ModalField } from './EditModal';
import { counterpartyFields, readCounterparty } from './counterpartyFields';
import { useFinance, type DailyTransaction } from '../context/FinanceContext';
import { intlLocale } from '../i18n/locale';
import { parseLocaleNumber } from '../lib/validators';
import { isCategoryKey, CATEGORIES } from '../lib/categories';
import { matchesTransferRule } from '../lib/transferRules';
import { findInternalTransfers } from '../lib/transfers';
import { isTransactionSegment } from '../lib/segments';
import { matchesOutlayRule, withSegment } from '../lib/outlays';
import { savingsAccountNumbers } from '../lib/account';

/**
 * The single transaction editor, shared by the Budget ledger and the Dashboard
 * recent-transactions list. Beyond description/amount/category/kind it carries
 * the "map to fixed expense" link and the "remember rule" back-fix, so editing a
 * row from anywhere behaves identically. Reads everything it needs from context;
 * the caller only supplies the transaction and a close handler.
 */
export default function EditTransactionModal({ tx, onClose, setUndo }: {
  tx: DailyTransaction;
  onClose: () => void;
  /** The page's undo toast, for the payments an "always outlay" rule marked. */
  setUndo?: (undo: { message: string; onUndo: () => void } | null) => void;
}) {
  const {
    t, lang, fixedExpenses, setFixedExpenses, dailyTransactions, setDailyTransactions,
    addCategoryRule, addLabelRule, transferRules, addTransferRule, removeTransferRule,
    outlayRules, addOutlayRule, unmarkOutlays, removeOutlayRule, internalTransferIds, savings, assets, accountLabels,
  } = useFinance();
  const [error, setError] = useState<string | undefined>();

  const { id, description, amount, category, kind, merchant, segment } = tx;

  const categoryOptions = [
    { value: '', label: t.uncategorized },
    ...CATEGORIES.filter(c => c.key !== 'income').map(c => ({ value: c.key, label: t.categoryLabels[c.key] })),
  ];

  // A fixed expense already mapped to this transaction (by its match pattern),
  // so the "Map to fixed expense" select can pre-select it.
  const hay = ` ${merchant ?? ''} ${description ?? ''} `.toLowerCase();
  const prevMapped = fixedExpenses.find(e => (e.match ?? '').trim() && hay.includes((e.match as string).trim().toLowerCase()));
  const expenseOptions = [
    { value: '', label: t.budgetPage.mapToFixedExpenseNone },
    ...fixedExpenses.map(e => ({ value: e.id, label: e.name })),
  ];

  // Rules already marking this transaction's destination as an own-account move,
  // so the "own account" toggle reflects (and can clear) the current state.
  const ownAccountRules = transferRules.filter(r => {
    const m = (r.match ?? '').trim().toLowerCase();
    return m && hay.includes(m);
  });
  const isOwnAccount = matchesTransferRule(tx, transferRules);
  // The same for "always an outlay" (new payments to this merchant).
  const matchingOutlayRules = outlayRules.filter(r => matchesOutlayRule(tx, [r]));
  const isAlwaysOutlay = matchingOutlayRules.length > 0;
  // "Not a transfer" only means something on a row the app nets out as a
  // transfer (matched pair or transfer rule), or one already marked so.
  const offerNotTransfer = internalTransferIds.has(id) || segment === 'notTransfer';
  // The other leg only counts again when the matcher paired this row with one.
  const notTransferHint = offerNotTransfer
    ? [
        segment === 'notTransfer' ? t.budgetPage.segmentNotTransferMarkedHint : t.budgetPage.segmentNotTransferHint,
        ...(findInternalTransfers(dailyTransactions).partner.has(id) ? [t.budgetPage.segmentNotTransferPairHint] : []),
      ].join(' ')
    : '';

  // Bank rows have the number the bank gave; a sync would overwrite another one.
  const isManual = !id.startsWith('eb-') && !tx.account;

  const fields: ModalField[] = [
    { key: 'description', label: t.editDescription, type: 'text', value: description },
    { key: 'amount', label: t.editAmount, type: 'number', value: amount.toString(),
      hint: typeof tx.originalAmount === 'number' && tx.originalCurrency
        ? t.budgetPage.originalAmount.replace('{amount}', `${tx.originalAmount.toLocaleString(intlLocale(lang), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${tx.originalCurrency}`)
        : undefined },
    { key: 'category', label: t.category, type: 'select', value: category ?? '', options: categoryOptions },
    { key: 'kind', label: t.txKind, type: 'select', value: kind === 'income' ? 'income' : 'expense', options: [
      { value: 'expense', label: t.txExpense },
      { value: 'income', label: t.txIncome },
    ] },
    ...(isManual ? counterpartyFields(t, savingsAccountNumbers(savings, assets.savingsAccounts ?? [], dailyTransactions, accountLabels), tx.counterpartyAccountNumber) : []),
    // Per-row override; a one-off only makes sense for money going out. An
    // outlay on money in is the refund of one (src/lib/segments.ts). Options and
    // hint follow the kind chosen in the form.
    { key: 'segment', label: t.budgetPage.segment, type: 'select', value: segment ?? '',
      hintFor: (v) => `${t.budgetPage.segmentHint} ${v.kind === 'income' ? t.budgetPage.segmentOutlayRefundHint : t.budgetPage.segmentOutlayHint}${notTransferHint ? ` ${notTransferHint}` : ''}`,
      optionsFor: (v) => [
        { value: '', label: t.budgetPage.segmentNormal },
        { value: 'transfer', label: t.budgetPage.segmentTransfer },
        ...(offerNotTransfer ? [{ value: 'notTransfer', label: t.budgetPage.segmentNotTransfer }] : []),
        ...(v.kind === 'income' ? [] : [{ value: 'oneOff', label: t.budgetPage.segmentOneOff }]),
        { value: 'outlay', label: v.kind === 'income' ? t.budgetPage.segmentOutlayRefund : t.budgetPage.segmentOutlay },
      ] },
    { key: 'alwaysOutlay', label: t.budgetPage.alwaysOutlay.replace('{merchant}', merchant || description), type: 'checkbox', value: isAlwaysOutlay ? 'true' : 'false', hint: t.budgetPage.alwaysOutlayHint, showWhen: (v) => v.kind !== 'income' },
    { key: 'mapExpense', label: t.budgetPage.mapToFixedExpense, type: 'select', value: prevMapped?.id ?? '', options: expenseOptions, hint: t.budgetPage.mapToFixedExpenseHint },
    // Own-account transfer: only meaningful for an outflow (money leaving to one
    // of your accounts). Hidden on income rows, which never count as spend anyway.
    ...(kind === 'income' ? [] : [{ key: 'ownAccount', label: t.budgetPage.markOwnAccount, type: 'checkbox' as const, value: isOwnAccount ? 'true' : 'false', hint: t.budgetPage.markOwnAccountHint }]),
    { key: 'rememberRule', label: t.budgetPage.rememberRule, type: 'checkbox', value: 'false', hint: t.budgetPage.rememberRuleHint },
    { key: 'ruleMatch', label: t.budgetPage.ruleMatch, type: 'text', value: merchant || description },
  ];

  const onSave = (vals: Record<string, string>) => {
    const newAmount = parseLocaleNumber(vals.amount, lang);
    if (!vals.description.trim() || isNaN(newAmount) || newAmount < 0) {
      setError(!vals.description.trim() ? t.editDescription + t.validation.requiredSuffix : t.editAmount + t.validation.positiveAmountSuffix);
      return;
    }
    const counterparty = isManual ? readCounterparty(vals) : undefined;
    if (counterparty === null) {
      setError(t.savingDialog.accountNumberInvalid);
      return;
    }
    const newKind = vals.kind === 'income' ? 'income' : 'expense';
    const nowAlwaysOutlay = vals.alwaysOutlay === 'true' && newKind === 'expense';
    // Unticking "always an outlay" removes the rule and makes this payment ordinary.
    const untickedAlways = newKind === 'expense' && !nowAlwaysOutlay && isAlwaysOutlay;
    const chosen = isTransactionSegment(vals.segment) ? vals.segment : undefined;
    const requested = untickedAlways && chosen === 'outlay' ? undefined : chosen;
    setDailyTransactions(dailyTransactions.map(x => x.id === id
      ? withSegment({ ...x, description: vals.description.trim(), amount: newAmount, category: vals.category.trim() || undefined, categorySource: vals.category.trim() ? 'manual' : undefined, ...(isManual ? { counterpartyAccountNumber: counterparty } : {}) }, newKind, requested)
      : x
    ));
    // "Always an outlay": add a rule when newly ticked (it also marks this
    // merchant's unmarked payments since the last payday, with an undo toast).
    if (nowAlwaysOutlay && !isAlwaysOutlay && vals.ruleMatch.trim()) {
      const marked = addOutlayRule(vals.ruleMatch.trim()).filter(x => x !== id);
      if (marked.length && setUndo) {
        setUndo({
          message: t.budgetPage.outlayBackApplied.replace('{n}', String(marked.length)),
          onUndo: () => { unmarkOutlays(marked); setUndo(null); },
        });
      }
    } else if (untickedAlways) matchingOutlayRules.forEach(r => removeOutlayRule(r.id));
    // Remember: create rules so matching rows (past + future) inherit only what
    // you actually changed here — the category and/or the custom name.
    if (vals.rememberRule === 'true' && vals.ruleMatch.trim()) {
      const newCat = vals.category.trim();
      if (isCategoryKey(newCat) && newCat !== (category ?? '')) addCategoryRule(vals.ruleMatch.trim(), newCat);
      const newName = vals.description.trim();
      if (newName && newName !== description) addLabelRule(vals.ruleMatch.trim(), newName);
    }
    // Own-account toggle: add a transfer rule when newly ticked (so this and every
    // matching row drops out of spend), or clear the matching rule(s) when unticked.
    const nowOwn = vals.ownAccount === 'true';
    if (nowOwn && !isOwnAccount && vals.ruleMatch.trim()) addTransferRule(vals.ruleMatch.trim());
    else if (!nowOwn && isOwnAccount) ownAccountRules.forEach(r => removeTransferRule(r.id));
    // Map to a fixed expense: set the chosen expense's match pattern (and clear a
    // previous mapping) so only these transactions draw it down.
    const newMap = vals.mapExpense;
    const prevMap = prevMapped?.id ?? '';
    if (newMap !== prevMap && vals.ruleMatch.trim()) {
      const pattern = vals.ruleMatch.trim();
      setFixedExpenses(fixedExpenses.map(e => {
        if (e.id === newMap) return { ...e, match: pattern };
        if (e.id === prevMap) return { ...e, match: undefined };
        return e;
      }));
    }
    onClose();
  };

  // Ticking "always an outlay" shows this payment as an outlay in the select,
  // and an income row cannot keep a one-off.
  const transform = (v: Record<string, string>, key: string) => {
    if (key === 'alwaysOutlay' && v.alwaysOutlay === 'true') return { ...v, segment: 'outlay' };
    if (key === 'kind' && v.kind === 'income' && v.segment === 'oneOff') return { ...v, segment: '' };
    return v;
  };

  return <EditModal title={description} fields={fields} error={error} onSave={onSave} onCancel={onClose} transform={transform} />;
}
