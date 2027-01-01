import { useId, useState } from 'react';
import { ChevronDown, Minus, ArrowLeft, Info } from 'lucide-react';
import { ModalShell } from './ui/ModalShell';
import { useFinance, type FixedExpense, type ExpenseType, type ExpenseDestinationKind } from '../context/FinanceContext';
import { usePct } from '../hooks/usePct';
import { format } from 'date-fns';
import { dateFnsLocale } from '../i18n/locale';
import { currentMonthKey } from '../lib/date';
import { followedAmount, paydownStampOnSave } from '../lib/automation';
import { paydownTargetOptions } from '../lib/savingsAllocation';
import { parseLocaleNumber, isNonEmpty } from '../lib/validators';
import { CATEGORIES, isCategoryKey } from '../lib/categories';
import { CHART } from '../lib/chartColors';
import { ownershipShares } from '../lib/ownership';

// The add/edit dialog for a fixed expense. Replaces the flat EditModal form with
// a grouped layout: essentials up front, the paydown destination reframed as the
// plain question "what happens to the money?", and the technical
// tracking/matching options tucked under a collapsed "Advanced" section.
//
// Money that stays yours is not here: a saving is its own record with its own
// dialog (SavingDialog.tsx). One door each, so a transfer can no longer be
// created as a bill by picking the wrong chip.

type Flow = 'none' | 'debt';
const TYPE_ORDER: ExpenseType[] = ['fixed', 'variable', 'subscription', 'insurance'];
const TYPE_COLOR: Record<ExpenseType, string> = {
  fixed: CHART.teal, variable: CHART.forest, subscription: CHART.slate, insurance: CHART.rust,
};

interface Props {
  expense?: FixedExpense;
  onSave: (payload: Omit<FixedExpense, 'id'>) => void;
  onClose: () => void;
}

const lblBare = 'block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-2)]';
const lbl = `${lblBare} mb-2`;
const input = 'w-full bg-[var(--bg-raised)] border border-[var(--border)] rounded-[10px] px-3.5 py-3 text-[15px] text-[var(--text-1)] outline-none focus:border-[var(--forest)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--forest)_30%,transparent)] placeholder:text-[var(--text-3)] transition-colors';

export default function ExpenseDialog({ expense, onSave, onClose }: Props) {
  const { t, lang, debts, housingMode, assets, currentMonth, formatCurrency, fixedExpenses, currentMortgage } = useFinance();
  const { fmtPct } = usePct();
  const uid = useId();
  // With a joint mortgage the amount may be the whole instalment (paid from a
  // joint account) or only the user's share of it; the rule engine grosses a
  // share up by the debt share so the loan is paid down by the whole instalment.
  const debtShare = ownershipShares(assets).debt;
  const [scope, setScope] = useState<'whole' | 'myShare'>(expense?.mortgagePaymentScope ?? 'whole');

  const [name, setName] = useState(expense?.name ?? '');
  const [amount, setAmount] = useState(expense ? String(expense.amount) : '');
  const [type, setType] = useState<ExpenseType>(expense?.type ?? 'fixed');
  const [flow, setFlow] = useState<Flow>(expense?.destinationKind ? 'debt' : 'none');
  const [paused, setPaused] = useState(!!expense?.automationPaused);

  // The stored target keeps an option even when the options no longer list it
  // (a first-time buyer's mortgage, a deleted debt), marked invalid, so the
  // select shows the real target and a save leaves it as it is.
  const storedTarget = expense?.destinationKind === 'mortgage' ? 'mortgage'
    : expense?.destinationKind === 'debt' ? `debt:${expense.debtId ?? ''}` : undefined;
  const debtOptions = paydownTargetOptions(t, { debts, housingMode, stored: storedTarget });
  const [debtTarget, setDebtTarget] = useState(storedTarget ?? debtOptions[0]?.v ?? '');
  const invalidTarget = !!debtOptions.find(o => o.v === debtTarget)?.invalid;
  const [category, setCategory] = useState<string>(expense?.category ?? '');
  const [match, setMatch] = useState(expense?.match ?? '');
  const [rollover, setRollover] = useState(!!expense?.rollover);
  const [advOpen, setAdvOpen] = useState(!!(expense?.category || expense?.match));
  const [error, setError] = useState('');

  const catOptions = [
    { value: '', label: t.trackCategoryNone },
    ...CATEGORIES.filter(c => c.key !== 'income').map(c => ({ value: c.key, label: t.categoryLabels[c.key] })),
  ];

  // Rollover only means something for an envelope (a category or match link).
  const isEnvelope = isCategoryKey(category) || !!match.trim();
  const typedAmount = parseLocaleNumber(amount, lang);
  const showScope = flow === 'debt' && debtTarget === 'mortgage' && !invalidTarget && debtShare < 1;
  const loanPaydown = scope === 'myShare' && debtShare > 0 ? typedAmount / debtShare : typedAmount;

  // A serial loan's payment falls every month: the expense can follow it, and the
  // monthly posting then writes the amount. One expense per loan does; a new
  // one starts so, a stored one keeps its choice.
  const target: Pick<FixedExpense, 'destinationKind' | 'debtId' | 'mortgagePaymentScope'> = flow !== 'debt' || invalidTarget ? {}
    : debtTarget === 'mortgage' ? { destinationKind: 'mortgage', mortgagePaymentScope: showScope && scope === 'myShare' ? 'myShare' : undefined }
    : { destinationKind: 'debt', debtId: debtTarget.slice(5) };
  const nextPayment = fixedExpenses.some(e => e.id !== expense?.id && e.followsLoan
    && e.destinationKind === target.destinationKind && e.debtId === target.debtId) ? undefined
    : followedAmount(target, currentMortgage, debts, debtShare);
  const [follow, setFollow] = useState<boolean>();
  const follows = nextPayment !== undefined && (follow ?? (storedTarget === debtTarget ? !!expense?.followsLoan : true));

  // The live row: a posting can have stamped it, or moved a followed amount,
  // while the dialog was open.
  const live = fixedExpenses.find(e => e.id === expense?.id) ?? expense;
  // Already following: the amount is this month's, as posted.
  const followed = live?.followsLoan && storedTarget === debtTarget && live.mortgagePaymentScope === target.mortgagePaymentScope
    ? live.amount : nextPayment ?? 0;

  const submit = () => {
    if (!isNonEmpty(name)) { setError(t.newExpenseName + t.validation.requiredSuffix); return; }
    if (!follows && !(typedAmount > 0)) { setError(t.newAmount + t.validation.positiveAmountSuffix); return; }

    let destinationKind: ExpenseDestinationKind | undefined;
    let debtId: string | undefined;
    if (flow === 'debt' && debtTarget === 'mortgage') destinationKind = 'mortgage';
    else if (flow === 'debt' && debtTarget.startsWith('debt:')) { destinationKind = 'debt'; debtId = debtTarget.slice(5) || undefined; }

    const automationPaused = destinationKind && paused ? true : undefined;
    const { lastPostedMonth, uncoveredMonths, moved, movedCharged } = paydownStampOnSave(
      live, { destinationKind, debtId, automationPaused }, currentMonthKey(), fixedExpenses);
    // Hidden without co-owners: keep whatever the rule had.
    const chosenScope = destinationKind !== 'mortgage' ? undefined : showScope ? scope : live?.mortgagePaymentScope;

    onSave({
      name: name.trim(),
      amount: follows ? followed : typedAmount,
      type,
      category: isCategoryKey(category) ? category : undefined,
      match: match.trim() || undefined,
      rollover: isEnvelope && rollover ? true : undefined,
      destinationKind,
      debtId,
      mortgagePaymentScope: chosenScope === 'myShare' ? 'myShare' : undefined,
      followsLoan: follows ? true : undefined,
      automationPaused,
      lastPostedMonth,
      uncoveredMonths,
      moved,
      movedCharged,
    });
  };

  const flowCard = (key: Flow, Icon: typeof Minus, title: string, desc: string) => {
    const on = flow === key;
    return (
      <button
        type="button"
        onClick={() => setFlow(key)}
        className={`text-left p-3 rounded-[11px] border transition-colors ${on
          ? 'border-[var(--forest)] bg-[var(--positive-bg)]'
          : 'border-[var(--border)] bg-[var(--bg-raised)] hover:border-[var(--border-strong)]'}`}
      >
        <span className={`w-[30px] h-[30px] rounded-[8px] grid place-items-center mb-2 ${on ? 'text-[var(--positive)]' : 'text-[var(--text-2)]'}`}
          style={{ background: on ? 'color-mix(in srgb, var(--forest) 22%, transparent)' : 'var(--surface-4)' }}>
          <Icon size={16} />
        </span>
        <span className="block text-[12.5px] font-semibold text-[var(--text-1)]">{title}</span>
        <span className={`block text-[10.5px] mt-0.5 leading-snug ${on ? 'text-[var(--positive)]' : 'text-[var(--text-3)]'}`}>{desc}</span>
      </button>
    );
  };

  const selectCls = `${input} appearance-none cursor-pointer pr-9`;

  return (
    <ModalShell
      title={expense ? expense.name : t.expenseDialog.addTitle}
      onClose={onClose}
      closeLabel={t.cancel}
      preventBackdropClose
      panelClassName="sm:min-w-[420px] sm:max-w-[460px] w-full"
      error={error}
      footer={
        <div className="flex gap-2.5 pt-4 mt-1">
          <button onClick={onClose} className="flex-1 py-3 rounded-[10px] text-[14px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors">{t.cancel}</button>
          <button onClick={submit} className="flex-1 py-3 rounded-[10px] text-[14px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-colors">{t.expenseDialog.save}</button>
        </div>
      }
    >
      <p className="text-[12px] text-[var(--text-3)] mt-1 mb-1">{t.expenseDialog.subtitle}</p>
      {format(currentMonth, 'yyyy-MM') > currentMonthKey() && (
        <p role="status" className="mt-2 px-3 py-2 rounded-[8px] text-[12px] leading-snug" style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>
          {t.expenseDialog.appliesFromNow.replace('{month}', format(currentMonth, 'MMMM', { locale: dateFnsLocale(lang) }))}
        </p>
      )}
      <div className="space-y-4 max-h-[64vh] overflow-y-auto -mx-1 px-1 pt-3">
        {/* essentials */}
        <div>
          <label htmlFor={`${uid}-name`} className={lbl}>{t.newExpenseName.replace(':', '')}</label>
          <input id={`${uid}-name`} className={input} autoFocus={!expense} value={name} onChange={e => setName(e.target.value)} placeholder={t.budgetPage.expenseNamePlaceholder} />
        </div>
        <div>
          <label className={lbl}>{t.expenseDialog.amountLabel}</label>
          <div className="relative">
            <input
              className={`${input} font-mono tabular-nums text-[17px] font-semibold pr-[72px] disabled:opacity-60`}
              inputMode="decimal"
              disabled={follows}
              value={follows ? String(followed) : amount}
              aria-label={t.expenseDialog.amountLabel}
              onChange={e => setAmount(e.target.value)}
              placeholder="0"
            />
            <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[13px] text-[var(--text-3)] pointer-events-none">
              {t.expenseDialog.perMonth}
            </span>
          </div>
        </div>
        <div>
          <label className={lbl}>{t.expenseTypeLabel.replace(':', '')}</label>
          <div className="flex flex-wrap gap-1.5">
            {TYPE_ORDER.map(ty => (
              <button
                key={ty}
                type="button"
                onClick={() => setType(ty)}
                className={`flex items-center gap-1.5 py-2.5 px-3 rounded-[9px] border text-[12px] font-medium transition-colors ${type === ty
                  ? 'border-[var(--border-strong)] bg-[color-mix(in_srgb,var(--text-1)_8%,transparent)] text-[var(--text-1)]'
                  : 'border-[var(--border)] bg-[var(--bg-raised)] text-[var(--text-2)] hover:text-[var(--text-1)]'}`}
              >
                <i className="w-2 h-2 rounded-[3px] shrink-0" style={{ background: TYPE_COLOR[ty] }} />
                {t.expenseType[ty]}
              </button>
            ))}
          </div>
        </div>

        {/* money flow */}
        <div>
          <label className={lbl}>{t.expenseDialog.moneyFlow}</label>
          <div className="grid grid-cols-2 gap-2">
            {flowCard('none', Minus, t.expenseDialog.flowNone, t.expenseDialog.flowNoneDesc)}
            {flowCard('debt', ArrowLeft, t.expenseDialog.flowDebt, t.expenseDialog.flowDebtDesc)}
          </div>

          {flow === 'debt' && (
            <div className="mt-3">
              {debtOptions.length === 0 ? (
                <p className="text-[12px] text-[var(--warning)]">{t.expenseDialog.noDebt}</p>
              ) : (
                <>
                  <div className="relative">
                    <select
                      className={selectCls}
                      value={debtTarget}
                      onChange={e => setDebtTarget(e.target.value)}
                      aria-label={t.expenseDialog.flowDebt}
                      aria-invalid={invalidTarget || undefined}
                      style={invalidTarget ? { color: 'var(--negative)' } : undefined}
                    >
                      {/* The select's red would otherwise colour every option in the list. */}
                      {debtOptions.map(o => (
                        <option key={o.v} value={o.v} disabled={o.invalid} style={o.invalid ? undefined : { color: 'var(--text-1)' }}>{o.l}</option>
                      ))}
                    </select>
                    <ChevronDown size={15} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--text-2)]" />
                  </div>
                  <Explainer text={t.expenseDialog.explainDebt} />
                  {nextPayment !== undefined && (
                    <fieldset className="mt-3">
                      <legend className={lbl}>{t.expenseDialog.amountLabel}</legend>
                      <div className="space-y-1.5">
                        {([true, false] as const).map(v => (
                          <label key={String(v)} className="flex items-center gap-2.5 cursor-pointer">
                            <input
                              type="radio"
                              name="followsLoan"
                              checked={follows === v}
                              onChange={() => setFollow(v)}
                              className="w-4 h-4 shrink-0 accent-[var(--forest)] cursor-pointer"
                            />
                            <span className="text-[12.5px] text-[var(--text-1)]">{v ? t.expenseDialog.followLoan : t.expenseDialog.fixedAmount}</span>
                          </label>
                        ))}
                      </div>
                      <p className="text-[11px] text-[var(--text-3)] mt-1.5 leading-snug">
                        {!follows ? t.expenseDialog.fixedAmountHint
                          : (debtTarget === 'mortgage' ? t.expenseDialog.followLoanHintMortgage : t.expenseDialog.followLoanHint)
                            .replace('{amount}', formatCurrency(nextPayment))}
                      </p>
                    </fieldset>
                  )}
                  {showScope && (
                    <fieldset className="mt-3">
                      <legend className={lbl}>{t.ownership.scopeLabel}</legend>
                      <div className="space-y-1.5">
                        {(['whole', 'myShare'] as const).map(v => (
                          <label key={v} className="flex items-center gap-2.5 cursor-pointer">
                            <input
                              type="radio"
                              name="mortgagePaymentScope"
                              checked={scope === v}
                              onChange={() => setScope(v)}
                              className="w-4 h-4 shrink-0 accent-[var(--forest)] cursor-pointer"
                            />
                            <span className="text-[12.5px] text-[var(--text-1)]">
                              {v === 'whole'
                                ? t.ownership.scopeWhole
                                : t.ownership.scopeMyShare.replace('{pct}', fmtPct(debtShare * 100))}
                            </span>
                          </label>
                        ))}
                      </div>
                      {typedAmount > 0 && !follows && (
                        <p className="text-[11px] text-[var(--text-3)] mt-1.5 leading-snug">
                          {t.ownership.scopeHint.replace('{amount}', formatCurrency(Math.round(loanPaydown)))}
                        </p>
                      )}
                    </fieldset>
                  )}
                </>
              )}
            </div>
          )}

          {flow !== 'none' && (
            <label className="flex items-start gap-2.5 mt-3 cursor-pointer">
              <input
                type="checkbox"
                checked={paused}
                onChange={e => setPaused(e.target.checked)}
                className="mt-0.5 w-4 h-4 shrink-0 accent-[var(--forest)] cursor-pointer"
              />
              <span>
                <span className="block text-[12.5px] font-medium text-[var(--text-1)]">{t.expenseDestination.pauseLabel}</span>
                <span className="block text-[11px] text-[var(--text-3)] mt-0.5 leading-snug">{t.expenseDestination.pauseHint}</span>
              </span>
            </label>
          )}
        </div>

        {/* advanced */}
        <div className="border-t border-[var(--border)] pt-1">
          <button
            type="button"
            onClick={() => setAdvOpen(o => !o)}
            className="w-full flex items-center justify-between py-3 text-[12.5px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors"
          >
            {t.expenseDialog.advanced}
            <ChevronDown size={16} className={`transition-transform ${advOpen ? 'rotate-180' : ''}`} />
          </button>
          {advOpen && (
            <div className="space-y-4 pb-1">
              <div>
                <label htmlFor={`${uid}-category`} className={lbl}>{t.trackCategoryLabel.replace(':', '')}</label>
                <div className="relative">
                  <select id={`${uid}-category`} className={selectCls} value={category} onChange={e => setCategory(e.target.value)}>
                    {catOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <ChevronDown size={15} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--text-2)]" />
                </div>
                <p className="text-[11px] text-[var(--text-3)] mt-1.5 leading-snug">{t.trackCategoryHint}</p>
              </div>
              <div>
                <label htmlFor={`${uid}-match`} className={lbl}>{t.budgetPage.matchPatternLabel}</label>
                <input id={`${uid}-match`} className={input} value={match} onChange={e => setMatch(e.target.value)} placeholder={t.budgetPage.matchPatternPlaceholder} />
                <p className="text-[11px] text-[var(--text-3)] mt-1.5 leading-snug">{t.budgetPage.matchPatternHint}</p>
              </div>
              {isEnvelope && (
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rollover}
                    onChange={e => setRollover(e.target.checked)}
                    className="mt-0.5 w-4 h-4 shrink-0 accent-[var(--forest)] cursor-pointer"
                  />
                  <span>
                    <span className="block text-[12.5px] font-medium text-[var(--text-1)]">{t.expenseDialog.rolloverLabel}</span>
                    <span className="block text-[11px] text-[var(--text-3)] mt-0.5 leading-snug">{t.expenseDialog.rolloverHint}</span>
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
}

function Explainer({ text }: { text: string }) {
  return (
    <div className="flex gap-2.5 mt-2.5 px-3 py-2.5 rounded-[10px] text-[12px] leading-relaxed"
      style={{ background: 'color-mix(in srgb, var(--forest) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--forest) 22%, transparent)', color: 'color-mix(in srgb, var(--forest) 60%, white)' }}>
      <Info size={15} className="shrink-0 mt-0.5 text-[var(--forest-light)]" />
      <span>{text}</span>
    </div>
  );
}
