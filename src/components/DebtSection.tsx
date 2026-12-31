import { useEffect, useState } from 'react';
import { PlusCircle, Trash2, Landmark } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { ResponsiveContainer } from './charts/ResponsiveContainer';
import { usePct } from '../hooks/usePct';
import { useFinance, type Debt, type DebtType, type FixedExpense } from '../context/FinanceContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import EditModal, { type ModalField } from './EditModal';
import ConfirmModal from './ConfirmModal';
import ChartTooltip from './ChartTooltip';
import { CHART, AXIS_PROPS, AXIS_PROPS_Y, GRID_PROPS } from '../lib/chartColors';
import { amortize, planPayoff, formatMonths, withLinkedPayments, paymentUnknown, clearPaymentUnknown, paymentDeferred, keepSerialPrincipal, debtRateStatus, unknownRateDebtIds, interestFreeEndingSoon, DEBT_TYPES, type PayoffStrategy, type DebtRateStatus } from '../lib/debt';
import { followersAfterLoanChange } from '../lib/automation';
import { currentMonthKey } from '../lib/date';
import { parseLocaleNumber, isValidYearMonth } from '../lib/validators';
import DebtPaydownVsPlanChart from './charts/DebtPaydownVsPlanChart';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { DeltaChip } from './ui/DeltaChip';
import { ProvenanceBadge } from './ui/ProvenanceBadge';
import { sanitizeRateHistory, withDebtRateChange, type PastRate } from '../lib/rateHistory';
import { badRateFrom, pastRateFields, rateFromField, readPastRate } from '../lib/pastRateFields';
import { intlLocale } from '../i18n/locale';
import { isCardDay, isLinkedCard } from '../lib/cardBills';
import { CardBills } from './CardBills';
import { useBalanceAges } from '../hooks/useBalanceAges';

// Debt-type role colours (CHART token mirrors — reused for swatches and the chart).
const DEBT_TYPE_COLOR: Record<DebtType, string> = {
  student: CHART.teal,
  consumer: CHART.slate,
  credit_card: CHART.rust, // typically the priciest
  other: CHART.other,
};

interface DebtSectionProps {
  /**
   * The rows to show. Defaults to the live debts. A recorded or projected month
   * passes its own resolved rows, so the card can never show today's balances
   * under another month's label.
   */
  debts?: Debt[];
  /** The fixed expenses that pay those debts down, from the same month.
   *  Defaults to the live ones. */
  fixedExpenses?: FixedExpense[];
  /**
   * Drop every write affordance and the payoff planner. History is a record and a
   * projection is a computation — neither is a place to plan from, and the planner
   * reasons about the real current month regardless of what is on screen.
   */
  readOnly?: boolean;
}

export default function DebtSection({ debts: debtsProp, fixedExpenses: expensesProp, readOnly = false }: DebtSectionProps = {}) {
  const { t, lang, debts: liveDebts, fixedExpenses: liveExpenses, setFixedExpenses, currentMortgage, savingsAllocations, setDebts, formatCurrency, markTouched, accountLabels, dailyTransactions, dataAccounts } = useFinance();
  const balanceAges = useBalanceAges();
  const debts = debtsProp ?? liveDebts;
  // What each debt is actually paid: its linked fixed expenses, never under the
  // minimum. The payoff figures use this; edits still write the stored debt.
  const paidDebts = withLinkedPayments(debts, expensesProp ?? liveExpenses, savingsAllocations);
  // Summed from the rows on screen rather than read off the context, so the total
  // can never disagree with the ledger above it.
  const totalDebt = debts.reduce((s, dbt) => s + Math.max(0, dbt.balance), 0);
  const reduced = useReducedMotion();
  const { fmtPct } = usePct();
  // Deferment is a real-world timeline, so measure it from the actual current
  // month, not the header picker's month.
  const nowKey = currentMonthKey();
  // A student loan is deferred (interest-free, no payment) while its
  // interest-free month is still in the future — Lånekassen "while studying".
  const isDeferred = (dbt: Debt) => paymentDeferred(dbt, nowKey);
  // The card reminder's button lands on /assets#debt.
  useEffect(() => {
    const show = () => { if (window.location.hash === '#debt') document.getElementById('debt')?.scrollIntoView({ block: 'start' }); };
    show();
    window.addEventListener('hashchange', show);
    return () => window.removeEventListener('hashchange', show);
  }, []);
  const [modal, setModal] = useState<{ editing?: Debt; error?: string } | null>(null);
  const [pastRate, setPastRate] = useState<{ debt: Debt; row?: PastRate; error?: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Debt | null>(null);
  const [strategy, setStrategy] = useState<PayoffStrategy>('avalanche');
  const [extra, setExtra] = useState(0);

  const d = t.debt;
  const lp = t.loanPage;
  const typeOptions = DEBT_TYPES.map(v => ({ value: v, label: d.types[v] }));
  const parseNum = (s: string) => { const n = parseLocaleNumber(s, lang); return isNaN(n) || n < 0 ? null : n; };

  const revolvingOptions = [
    { value: 'no', label: d.revolvingNo },
    { value: 'yes', label: d.revolvingYes },
  ];
  const rateStatusOptions: { value: DebtRateStatus; label: string }[] = [
    { value: 'known', label: d.rateKnown },
    { value: 'unknown', label: d.rateUnknownOption },
    { value: 'interestFree', label: d.rateInterestFree },
  ];
  // The form's starting status: a stored period (even a past one) shows as one,
  // so saving keeps it unless the user picks another status.
  const formRateStatus = (val: Partial<Debt>): DebtRateStatus =>
    val.interestFreeUntil && !val.revolving ? 'interestFree' : val.rateUnknown ? 'unknown' : 'known';
  const notRevolving = (v: Record<string, string>) => v.revolving !== 'yes';
  // The accounts a card can be: the synced ones, cards first. Accounts merged
  // under one name are one choice.
  const accountOptions = (current?: string) => {
    const cards = new Set(dailyTransactions.filter(tx => tx.accountType === 'CARD').map(tx => tx.account));
    const seen = new Set<string>();
    const options = [...dataAccounts]
      .sort((a, b) => Number(b.key === current) - Number(a.key === current) || Number(cards.has(b.key)) - Number(cards.has(a.key)))
      .filter(a => { const k = accountLabels[a.key] || a.key; if (seen.has(k)) return false; seen.add(k); return true; })
      .map(a => ({ value: a.key, label: [accountLabels[a.key] || a.accountName || a.key, a.bank].filter(Boolean).join(' · ') }));
    if (current && !options.some(o => o.value === current)) options.unshift({ value: current, label: current });
    return [{ value: '', label: d.bankAccountNone }, ...options];
  };
  const closingOptions = [
    { value: '', label: d.closingMonthEnd },
    ...Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: d.closingOnDay.replace('{day}', String(i + 1)) })),
  ];
  const linked = (v: Record<string, string>) => v.revolving === 'yes' && !!v.bankAccount;
  const debtFields = (val: Partial<Debt>): ModalField[] => [
    { key: 'name', label: d.name, type: 'text', value: val.name ?? '' },
    { key: 'type', label: d.typeLabel, type: 'select', value: val.type ?? 'student', options: typeOptions },
    { key: 'balance', label: d.balance, type: 'number', value: val.balance != null ? String(val.balance) : '', showWhen: v => !linked(v) },
    { key: 'revolving', label: d.revolvingLabel, type: 'select', value: val.revolving ? 'yes' : 'no', options: revolvingOptions, hint: d.revolvingHint },
    {
      key: 'bankAccount', label: d.bankAccount, type: 'select', value: val.bankAccount ?? '', options: accountOptions(val.bankAccount),
      hint: d.bankAccountHint, showWhen: v => v.revolving === 'yes' && (dataAccounts.length > 0 || !!v.bankAccount),
    },
    { key: 'rateStatus', label: d.rateStatusLabel, type: 'select', value: formRateStatus(val), options: rateStatusOptions, showWhen: notRevolving },
    // Interest-free period: the first month interest is charged. A student loan
    // (Lånekassen) also waits with the payment until then.
    {
      key: 'interestFreeUntil', label: d.interestFreeLabel, type: 'monthpicker', pickerMode: 'month',
      value: val.interestFreeUntil ?? '',
      hintFor: (v) => (v.type === 'student' ? d.interestFreeHint : d.interestFreeHintOther),
      showWhen: (v) => notRevolving(v) && v.rateStatus === 'interestFree',
    },
    {
      key: 'rate', label: d.rate, type: 'number', value: val.rate != null && !val.rateUnknown ? String(val.rate) : '',
      hintFor: (v) => (v.rateStatus === 'interestFree' ? d.rateAfterHint : v.rateStatus === 'unknown' ? d.rateUnknownHint : ''),
      showWhen: notRevolving,
    },
    ...(val.id && !val.rateUnknown ? [{ ...rateFromField(lp), showWhen: (v: Record<string, string>) => notRevolving(v) && v.rateStatus === 'known' }] : []),
    { key: 'minPayment', label: d.minPayment, type: 'number', value: val.minPayment != null && !val.minPaymentUnknown ? String(val.minPayment) : '', showWhen: notRevolving },
    {
      key: 'loanType', label: d.loanTypeLabel, type: 'select', value: val.loanType ?? 'annuity', showWhen: notRevolving,
      hintFor: v => [d.loanTypeHint, ...(v.loanType === 'serial' ? [] : liveExpenses
        .filter(e => e.followsLoan && e.destinationKind === 'debt' && e.debtId === val.id)
        .map(e => d.followerStops.replace('{name}', e.name)))].join(' '),
      options: [{ value: 'annuity', label: t.loanPage.loanTypeAnnuity }, { value: 'serial', label: t.loanPage.loanTypeSerial }],
    },
    // Credit frame — only meaningful for a card / revolving line. The lending-rule
    // debt (gjeldsgrad) counts the full frame, so record it to size headroom right.
    {
      key: 'creditLimit', label: d.creditLimit, type: 'number',
      value: val.creditLimit != null ? String(val.creditLimit) : '', hint: d.creditLimitHint,
      showWhen: (v) => v.type === 'credit_card' || v.revolving === 'yes',
    },
    { key: 'closingDay', label: d.closingDay, type: 'select', value: val.closingDay ? String(val.closingDay) : '', options: closingOptions, hint: d.closingDayHint, showWhen: linked },
    { key: 'paymentDay', label: d.paymentDay, type: 'number', value: val.paymentDay ? String(val.paymentDay) : '', hint: d.paymentDayHint, showWhen: linked },
  ];

  const validate = (v: Record<string, string>) => {
    const revolving = v.revolving === 'yes';
    const isLinked = linked(v);
    // A linked card's balance comes from its rows, so an empty field is fine.
    const balance = parseNum(v.balance) ?? (isLinked ? 0 : null);
    if (!v.name.trim() || balance === null) return null;
    // A revolving card is paid in full → rate/minPayment are irrelevant (default 0
    // and never used in the payoff plan). Otherwise both are required, except a
    // rate marked unknown (or unknown after an interest-free period): blank = 0.
    const status = v.rateStatus as DebtRateStatus;
    const rate = parseNum(v.rate), minPayment = parseNum(v.minPayment);
    const rateOptional = status === 'unknown' || status === 'interestFree';
    if (!revolving && ((rate === null && !(rateOptional && v.rate.trim() === '')) || minPayment === null)) return null;
    const interestFree = !revolving && status === 'interestFree';
    if (interestFree && !isValidYearMonth(v.interestFreeUntil)) return null;
    // A credit frame is only kept for a card / revolving line (else it's meaningless);
    // blank or invalid leaves it unset so the lending math falls back to the balance.
    const isCard = v.type === 'credit_card' || revolving;
    const creditLimit = parseNum(v.creditLimit);
    return {
      name: v.name.trim(),
      type: v.type as DebtType,
      balance,
      rate: revolving ? 0 : rate ?? 0,
      minPayment: revolving ? 0 : minPayment!,
      revolving,
      loanType: !revolving && v.loanType === 'serial' ? 'serial' as const : undefined,
      creditLimit: isCard && creditLimit !== null ? creditLimit : undefined,
      bankAccount: isLinked ? v.bankAccount : undefined,
      closingDay: isLinked && v.closingDay ? Number(v.closingDay) : undefined,
      paymentDay: isLinked && v.paymentDay.trim() ? parseNum(v.paymentDay) ?? undefined : undefined,
      interestFreeUntil: interestFree ? v.interestFreeUntil : undefined,
      // Unknown: marked so, or an interest-free period with no rate after it.
      rateUnknown: !revolving && (status === 'unknown' || (interestFree && rate === null)) ? true : undefined,
    };
  };
  const err = (error: string = t.validation.fillAllFields) => setModal(p => p && { ...p, error });
  const badPaymentDay = (v: Record<string, string>) =>
    linked(v) && v.paymentDay.trim() !== '' && !isCardDay(parseNum(v.paymentDay), 31);

  const openAdd = () => setModal({});
  const openEdit = (debt: Debt) => setModal({ editing: debt });
  // Saves on the live debts, not the rows shown: a month that turned while the
  // dialog was open makes those the last month's. A posting can have moved the
  // balance meanwhile, so it is written, and stamped, only when changed.
  const save = (v: Record<string, string>, changed: (key: string) => boolean) => {
    if (badPaymentDay(v)) return err(d.paymentDayInvalid);
    const parsed = validate(v); if (!parsed) return err();
    const from = modal?.editing && !parsed.revolving && v.rateStatus === 'known' ? v.from ?? '' : '';
    if (badRateFrom(from)) return err(lp.rateFromInvalid);
    const id = modal?.editing?.id;
    if (!id) setDebts([...liveDebts, { id: crypto.randomUUID(), ...parsed }]);
    else {
      const balanceOf = (x: Debt) => (changed('balance') ? parsed.balance : x.balance);
      const edited = (x: Debt): Debt => keepSerialPrincipal(x, {
        ...x, ...parsed, balance: balanceOf(x), minPayment: changed('minPayment') ? parsed.minPayment : x.minPayment,
        ...(from ? { rateHistory: withDebtRateChange(x, parsed.rate, from).rateHistory } : {}),
      }, nowKey);
      const next = liveDebts.map(x => x.id === id ? clearPaymentUnknown(edited(x)) : x);
      setDebts(next);
      const expenses = followersAfterLoanChange(liveExpenses, currentMortgage, next, { share: 1, fee: 0 }, id);
      if (expenses !== liveExpenses) setFixedExpenses(expenses);
      if (liveDebts.some(x => x.id === id && x.balance !== balanceOf(x))) markTouched(`debts.${id}.balance`);
    }
    setModal(null);
  };

  const setRateHistory = (id: string, change: (rows: PastRate[]) => PastRate[]) =>
    setDebts(liveDebts.map(x => (x.id === id ? { ...x, rateHistory: change(x.rateHistory ?? []) } : x)));
  const editPastRate = (debt: Debt, row?: PastRate) => setPastRate({ debt, row });
  const savePastRate = (v: Record<string, string>) => {
    if (!pastRate) return;
    const rate = readPastRate(v, lang);
    if (!rate) return setPastRate({ ...pastRate, error: lp.pastRateInvalid });
    setRateHistory(pastRate.debt.id, rows => sanitizeRateHistory([...rows.filter(r => r.until !== pastRate.row?.until), rate]));
    setPastRate(null);
  };

  const plan = planPayoff(paidDebts, extra, strategy, nowKey);
  const baseline = planPayoff(paidDebts, 0, strategy, nowKey);
  const interestSaved = isFinite(baseline.totalInterest) && isFinite(plan.totalInterest)
    ? Math.max(0, baseline.totalInterest - plan.totalInterest) : 0;
  // A debt with an unknown rate runs at its placeholder rate: the totals are incomplete.
  const planPartial = unknownRateDebtIds(paidDebts).length > 0;
  const fmtAxis = (v: number) => Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v));

  return (
    <Card id="debt" data-tour="debt" padding="none" className="scroll-mt-24 p-5 md:p-7 space-y-5">
      <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
        <div className="flex items-center gap-2">
          <Landmark size={14} strokeWidth={2} className="text-[var(--text-2)]" />
          <SectionLabel as="h2">{d.title}</SectionLabel>
        </div>
        {!readOnly && (
          <button onClick={openAdd} className="text-[var(--accent)] hover:opacity-70 transition-opacity" aria-label={d.add}>
            <PlusCircle size={18} strokeWidth={2} />
          </button>
        )}
      </div>

      {debts.length === 0 ? (
        <p className="text-[13px]" style={{ color: 'var(--text-3)' }}>{d.none}</p>
      ) : (
        <>
          {/* Ledger */}
          <div className="space-y-0">
            {debts.map((debt, i) => {
              const deferred = isDeferred(debt);
              const payment = paidDebts[i].minPayment;
              const rateStatus = debtRateStatus(debt, nowKey);
              const endsIn = interestFreeEndingSoon(debt, nowKey);
              // A rate that is a placeholder gives no payoff figures; an
              // interest-free debt is planned month by month (0% until the end).
              const a = debt.revolving || deferred || debt.rateUnknown ? null
                : rateStatus === 'interestFree' ? planPayoff([paidDebts[i]], 0, strategy, nowKey)
                : amortize(debt.balance, debt.rate, payment, debt.loanType);
              const age = readOnly ? undefined : balanceAges.get(`debts.${debt.id}.balance`);
              return (
                <div key={debt.id} className="py-3 border-b border-[var(--border)] last:border-0">
                  <div className="flex items-center justify-between group gap-3">
                    <button
                      type="button"
                      disabled={readOnly}
                      aria-label={`${t.edit} — ${debt.name}`}
                      className={`min-w-0 text-left ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}
                      onClick={() => openEdit(debt)}
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-[7px] h-[7px] rounded-[2px] shrink-0" style={{ background: DEBT_TYPE_COLOR[debt.type] }} />
                        <span className={`text-[13px] font-medium text-[var(--text-1)] ${isLinkedCard(debt) ? 'md:truncate' : 'truncate'}`}>{debt.name}</span>
                        <span className={`text-[10px] uppercase tracking-wider shrink-0 ${isLinkedCard(debt) ? 'max-md:hidden' : ''}`} style={{ color: 'var(--text-3)' }}>{d.types[debt.type]}</span>
                        {!readOnly && paymentUnknown(paidDebts[i]) && (
                          <span title={d.paymentUnknownHint} className="shrink-0"><DeltaChip tone="warning" size="sm">{d.paymentUnknown}</DeltaChip></span>
                        )}
                        {!readOnly && debt.rateUnknown && !debt.revolving && (
                          <span title={d.rateUnknownHint} className="shrink-0"><DeltaChip tone="warning" size="sm">{d.rateUnknownChip}</DeltaChip></span>
                        )}
                        {!readOnly && endsIn !== null && (
                          <span className="shrink-0"><DeltaChip tone="warning" size="sm">{d.interestStartsChip.replace('{date}', debt.interestFreeUntil ?? '')}</DeltaChip></span>
                        )}
                        {age?.stale && <ProvenanceBadge className="shrink-0" staleMonths={age.monthsOld} />}
                      </div>
                      <div className="text-[11px] mt-0.5 ml-[15px]" style={{ color: 'var(--text-3)' }}>
                        {debt.revolving ? (
                          isLinkedCard(debt)
                            ? [d.cardBadge, debt.paymentDay ? d.cardPaymentDay.replace('{day}', String(debt.paymentDay)) : ''].filter(Boolean).join(' · ')
                            : d.revolvingBadge
                        ) : deferred ? (
                          d.interestFreeTag.replace('{date}', debt.interestFreeUntil ?? '')
                        ) : !a ? (
                          <>
                            {rateStatus === 'interestFree' && `${d.interestFreeTag.replace('{date}', debt.interestFreeUntil ?? '')} · `}
                            {formatCurrency(payment)}/{t.common.moAbbr}
                          </>
                        ) : (
                          <>
                            {debt.loanType === 'serial' && `${t.loanPage.loanTypeSerial} · `}
                            {rateStatus === 'interestFree'
                              ? `${d.interestFreeTag.replace('{date}', debt.interestFreeUntil ?? '')} · ${d.rateAfterTag.replace('{rate}', debt.rate.toFixed(1))}`
                              : fmtPct(debt.rate, 1)} · {formatCurrency(payment)}/{t.common.moAbbr}
                            {' · '}
                            {a.feasible
                              ? `${d.payoffIn} ${formatMonths(a.months, d.duration)} · ${formatCurrency(Math.round(a.totalInterest))} ${d.interestLabel}`
                              : d.never}
                          </>
                        )}
                      </div>
                    </button>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        disabled={readOnly}
                        aria-label={`${t.edit} — ${debt.name}`}
                        className={`text-[13px] font-mono font-medium text-[var(--text-1)] ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}
                        onClick={() => openEdit(debt)}
                      >
                        {formatCurrency(debt.balance)}
                      </button>
                      {!readOnly && (
                        <button onClick={() => setPendingDelete(debt)} className="text-[var(--text-2)] hover:text-[var(--negative)] row-action" aria-label={`${t.delete} — ${debt.name}`}>
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                  {!readOnly && !debt.revolving && !!debt.rateHistory?.length && (
                    <div className="mt-1 ml-[15px] flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {[...debt.rateHistory].reverse().map(r => {
                        const month = new Date(`${r.until}-15`).toLocaleDateString(intlLocale(lang), { month: 'short', year: 'numeric' });
                        return (
                          <span key={r.until} className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => editPastRate(debt, r)} className="hover:text-[var(--text-1)] transition-colors">
                              {lp.pastRateUntil.replace('{month}', month)}: {fmtPct(r.ratePct, 2)}
                            </button>
                            <button type="button" onClick={() => setRateHistory(debt.id, rows => rows.filter(x => x.until !== r.until))}
                              aria-label={`${lp.pastRateRemove.replace('{month}', month)} — ${debt.name}`} className="p-1 hover:text-[var(--negative)] transition-colors">
                              <Trash2 size={12} />
                            </button>
                          </span>
                        );
                      })}
                      <button type="button" onClick={() => editPastRate(debt)} className="text-[var(--accent)] hover:opacity-80 transition-opacity">{lp.pastRateAdd}</button>
                    </div>
                  )}
                  {!readOnly && isLinkedCard(debt) && <CardBills card={debt} />}
                </div>
              );
            })}
            <div className="pt-4 flex justify-between items-baseline">
              <SectionLabel>{d.sum}</SectionLabel>
              <span className="text-xl font-bold font-mono" style={{ color: totalDebt > 0 ? 'var(--negative)' : 'var(--text-1)' }}>{totalDebt > 0 ? '−' : ''}{formatCurrency(totalDebt)}</span>
            </div>
          </div>

          {/* Payoff planner — live only. It plans forward from the real current
              month, so hanging it off a recorded or projected balance would be
              answering a question nobody asked. */}
          {!readOnly && (
          <div className="pt-5 border-t border-[var(--border)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SectionLabel>{d.planner}</SectionLabel>
              <div className="inline-flex p-1 rounded-[8px] border" style={{ background: 'var(--bg-2)', borderColor: 'var(--rule)' }}>
                {(['avalanche', 'snowball'] as PayoffStrategy[]).map(s => (
                  <button key={s} onClick={() => setStrategy(s)}
                    className="px-3 h-7 rounded-[6px] text-[12px] font-medium transition-colors"
                    style={{ background: strategy === s ? 'var(--bg-3)' : 'transparent', color: strategy === s ? 'var(--brass)' : 'var(--text-2)' }}>
                    {s === 'avalanche' ? d.avalanche : d.snowball}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-[0.1em]" style={{ color: 'var(--text-3)' }}>{d.extra}</span>
                <div className="flex items-center gap-1.5">
                  <input type="number" min={0} step={500} value={extra || ''} onChange={e => setExtra(Math.max(0, Number(e.target.value) || 0))}
                    className="w-28 h-9 px-3 rounded-[6px] text-[14px] font-mono outline-none border bg-[var(--bg-raised)] border-[var(--border)] text-[var(--text-1)]" placeholder="0" />
                  <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>kr/{t.common.moAbbr}</span>
                </div>
              </label>
              <Stat label={d.debtFree} value={formatMonths(plan.months, d.duration)} accent={plan.feasible ? 'var(--forest-light)' : 'var(--negative)'} />
              <Stat label={d.totalInterest} value={plan.feasible ? formatCurrency(Math.round(plan.totalInterest)) : '—'} accent="var(--text-1)" />
              {extra > 0 && interestSaved > 0 && (
                <Stat label={d.interestSaved} value={formatCurrency(Math.round(interestSaved))} sub={d.vsMinimum} accent="var(--forest-light)" />
              )}
            </div>
            {planPartial && (
              <p className="text-[11px]" style={{ color: 'var(--warning)' }}>{d.planPartialNote}</p>
            )}

            {plan.feasible && plan.balanceSeries.length > 2 && (
              <div className="h-[180px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={plan.balanceSeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="debtGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={CHART.rust} stopOpacity={0.18} />
                        <stop offset="100%" stopColor={CHART.rust} stopOpacity={0.18} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid {...GRID_PROPS} />
                    <XAxis dataKey="month" tickFormatter={(m: number) => `${Math.round(m / 12)}${t.common.yrAbbr}`} {...AXIS_PROPS} />
                    <YAxis tickFormatter={fmtAxis} {...AXIS_PROPS_Y} width={44} />
                    <Tooltip content={<ChartTooltip />} />
                    <Area isAnimationActive={!reduced} type="monotone" dataKey="total" name={d.sum} stroke={CHART.rust} fill="url(#debtGrad)" strokeWidth={1.8} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}

            {/* Plan-vs-actual against recorded snapshots (renders only when ≥2 months) */}
            <DebtPaydownVsPlanChart />
          </div>
          )}
        </>
      )}

      {modal && (
        <EditModal
          title={modal.editing?.name ?? d.add}
          fields={debtFields(modal.editing ?? {})}
          error={modal.error}
          onSave={save}
          onCancel={() => setModal(null)}
        />
      )}
      {pastRate && (
        <EditModal
          title={`${pastRate.debt.name}: ${lp.pastRateTitle}`}
          fields={pastRateFields(lp, pastRate.row).map(f => (f.key === 'until' ? { ...f, hint: d.pastRateHint } : f))}
          error={pastRate.error}
          onSave={savePastRate}
          onCancel={() => setPastRate(null)}
        />
      )}
      {pendingDelete && (
        <ConfirmModal
          title={t.confirmDelete}
          message={`${t.delete}: ${pendingDelete.name}?`}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          danger
          onConfirm={() => { setDebts(liveDebts.filter(x => x.id !== pendingDelete.id)); setPendingDelete(null); }}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </Card>
  );
}

function Stat({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-[0.1em]" style={{ color: 'var(--text-3)' }}>{label}</div>
      <div className="text-[18px] font-semibold font-mono tabular-nums leading-tight mt-0.5" style={{ color: accent }}>{value}</div>
      {sub && <div className="text-[10px] mt-0.5" style={{ color: 'var(--text-3)' }}>{sub}</div>}
    </div>
  );
}
