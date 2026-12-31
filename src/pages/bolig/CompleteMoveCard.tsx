import { useState } from 'react';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import EditModal, { type ModalField } from '../../components/EditModal';
import { useDateFormatter } from '../../components/ResidenceHistory';
import { Card } from '../../components/ui/Card';
import { SectionLabel } from '../../components/ui/SectionLabel';
import { currentMonthKey } from '../../lib/date';
import { effectiveRemainingMonths, formatTerm } from '../../lib/loanTerm';
import { planMove, sellableHomes, suggestedNewLoan, type MoveInput, type MovePlan } from '../../lib/move';
import { ownershipShares } from '../../lib/ownership';
import { makeId } from '../../lib/savingsMigration';
import { parseLocaleNumber } from '../../lib/validators';

/** Completes the move planned in "Kjøpe & selge": asks for what the page does
 *  not know, shows every change, and writes it only when the user confirms. */
export default function CompleteMoveCard() {
  const { t, lang, residences, assets, homeowner, transition, loan, completeMove } = useFinance();
  const lp = t.loanPage;
  const m = lp.move;
  const [step, setStep] = useState<'closed' | 'form' | 'confirm'>('closed');
  // What was typed, so "back" from the confirmation keeps it.
  const [values, setValues] = useState<Record<string, string>>({});
  // Planned again from the live data on each render, so a sync while the
  // confirmation is open cannot save an older history.
  const [draft, setDraft] = useState<{ input: MoveInput; ids: Parameters<typeof planMove>[3] } | null>(null);
  const [error, setError] = useState<string | undefined>();

  const state = { residences, assets, homeowner, transition, loan };
  const homes = sellableHomes(residences);
  const plan = step === 'confirm' && draft ? planMove(state, draft.input, currentMonthKey(), draft.ids) : null;

  const open = () => {
    const sold = homes[0];
    setValues({
      soldId: sold.id,
      moveOutDate: sold.moveOutDate || '',
      salePrice: String(sold.salePrice ?? Math.round(transition.currentHouseValue)),
      address: '',
      moveInDate: '',
      purchasePrice: String(loan.kjoepesum),
      loanAmount: String(suggestedNewLoan(state)),
    });
    setError(undefined);
    setStep('form');
  };

  const fields: ModalField[] = [
    ...(homes.length > 1
      ? [{ key: 'soldId', label: m.soldHome, type: 'select' as const, options: homes.map(h => ({ value: h.id, label: h.address })) }]
      : []),
    { key: 'moveOutDate', label: m.moveOut, type: 'monthpicker' as const, pickerMode: 'day' as const, placeholder: '2024-09-01' },
    { key: 'salePrice', label: m.salePrice, type: 'number' as const, hint: m.salePriceHint },
    // A new home already in the history is picked, not entered again.
    { key: 'address', label: m.newAddress, type: 'text' as const, placeholder: lp.propertyAddressPlaceholder, suggestions: homes.length > 1 ? homes.map(h => h.address) : undefined },
    { key: 'moveInDate', label: m.moveIn, type: 'monthpicker' as const, pickerMode: 'day' as const, placeholder: '2024-09-01' },
    { key: 'purchasePrice', label: lp.propertyPurchasePrice, type: 'number' as const, hint: m.purchasePriceHint },
    { key: 'loanAmount', label: m.newLoan, type: 'number' as const, hint: m.newLoanHint },
  ].map(f => ({ ...f, value: values[f.key] ?? '' }));

  const review = (vals: Record<string, string>) => {
    setValues({ ...values, ...vals });
    const input: MoveInput = {
      soldId: vals.soldId ?? values.soldId,
      moveOutDate: vals.moveOutDate,
      salePrice: vals.salePrice.trim() ? parseLocaleNumber(vals.salePrice, lang) : null,
      address: vals.address,
      moveInDate: vals.moveInDate,
      purchasePrice: parseLocaleNumber(vals.purchasePrice, lang),
      loanAmount: parseLocaleNumber(vals.loanAmount, lang),
    };
    const ids = {
      residence: makeId('res'),
      coOwner: { id: makeId('coo'), name: t.ownership.defaultName.replace('{n}', String((assets.coOwners ?? []).length + 1)) },
    };
    const result = planMove(state, input, currentMonthKey(), ids);
    if (!result.ok) { setError(m.errors[result.error]); return; }
    setError(undefined);
    setDraft({ input, ids });
    setStep('confirm');
  };

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-4">
      <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
        <ArrowLeftRight size={14} strokeWidth={2} className="text-[var(--text-2)]" />
        <SectionLabel>{m.title}</SectionLabel>
      </div>
      <p className="text-[13px] text-[var(--text-2)] max-w-2xl">{m.intro}</p>
      {homes.length > 0 ? (
        <button
          type="button"
          onClick={open}
          className="px-4 py-2.5 rounded-[6px] bg-[var(--forest)] text-[var(--text)] text-[13px] font-medium hover:bg-[var(--forest-dim)] transition-colors"
        >
          {m.start}
        </button>
      ) : (
        <p className="text-[13px] text-[var(--text-1)]">{m.needsHome}</p>
      )}

      {step === 'form' && (
        <EditModal title={m.title} fields={fields} error={error} saveLabel={m.next} onSave={review} onCancel={() => setStep('closed')} />
      )}
      {plan?.ok && (
        <EditModal
          title={m.confirmTitle}
          fields={[]}
          header={<MoveChanges plan={plan} />}
          saveLabel={m.confirm}
          cancelLabel={m.back}
          onSave={() => { completeMove(plan); setStep('closed'); }}
          onCancel={() => setStep('form')}
        />
      )}
    </Card>
  );
}

/** Every change the plan makes, before and after. */
function MoveChanges({ plan: p }: { plan: MovePlan }) {
  const { t, assets, homeowner, formatCurrency } = useFinance();
  const lp = t.loanPage;
  const m = lp.move;
  const fmtDate = useDateFormatter();
  const money = (n: number) => formatCurrency(Math.round(n));
  const month = currentMonthKey();
  const term = (h: typeof homeowner) => formatTerm(effectiveRemainingMonths(h, month), { years: lp.yearsSuffix, months: lp.monthsSuffix });
  const pct = (n: number) => `${n.toFixed(2)}%`;
  const before = ownershipShares(assets, month);
  const after = ownershipShares({ coOwners: p.coOwners }, month);
  const rows: [string, string, string][] = [
    [m.houseValue, money(assets.houseValue), money(p.houseValue)],
    [t.currentMortgageBalance, money(assets.houseDebt), money(p.houseDebt)],
    [t.originalLoanAmount, money(homeowner.originalLoanAmount), money(p.homeowner.originalLoanAmount)],
    [lp.nominalRate, pct(homeowner.rente), pct(p.homeowner.rente)],
    [t.yearsRemaining, term(homeowner), term(p.homeowner)],
    [lp.termFee, money(homeowner.termingebyr), money(p.homeowner.termingebyr)],
    [lp.loanStartDate, fmtDate(homeowner.startDate) || '–', fmtDate(p.homeowner.startDate) || '–'],
    [lp.accountLabel, homeowner.accountLabel || '–', p.homeowner.accountLabel || '–'],
    [lp.notifiedRate, homeowner.notifiedRate ? pct(homeowner.notifiedRate) : '–', '–'],
    [m.myShare, pct(before.own * 100), pct(after.own * 100)],
    [m.myDebtShare, pct(before.debt * 100), pct(after.debt * 100)],
    [m.mode, t.housingModeTransitioning, t.housingModeHomeowner],
  ];
  const soldLine = (p.sold.salePrice != null ? m.soldLinePrice : m.soldLine)
    .replace('{date}', fmtDate(p.sold.moveOutDate)).replace('{amount}', money(p.sold.salePrice ?? 0));
  return (
    <div className="space-y-4 text-[13px] text-[var(--text-1)]">
      <div className="space-y-2">
        <SectionLabel>{m.historyHeading}</SectionLabel>
        <div><span className="font-medium">{p.sold.address}</span><div className="text-[12px] text-[var(--text-2)]">{soldLine}</div></div>
        <div>
          <span className="font-medium">{p.home.address}</span>
          <div className="text-[12px] text-[var(--text-2)]">
            {m.newLine.replace('{date}', fmtDate(p.home.moveInDate)).replace('{amount}', money(p.houseValue))}
          </div>
        </div>
      </div>
      <div className="space-y-2">
        <SectionLabel>{m.currentHeading}</SectionLabel>
        {rows.filter(([, a, b]) => a !== b).map(([label, a, b]) => (
          <div key={label}>
            <div className="text-[12px] text-[var(--text-2)]">{label}</div>
            <div className="font-mono flex items-center gap-1.5 flex-wrap">
              <span>{a}</span>
              <ArrowRight size={12} className="text-[var(--text-3)] shrink-0" aria-hidden="true" />
              <span>{b}</span>
            </div>
          </div>
        ))}
      </div>
      <p className="text-[12px] text-[var(--text-2)]">{m.unchanged}</p>
    </div>
  );
}
