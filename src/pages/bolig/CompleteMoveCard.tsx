import { useState } from 'react';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { usePct } from '../../hooks/usePct';
import { useFinance, type Assets, type Residence } from '../../context/FinanceContext';
import EditModal, { type ModalField } from '../../components/EditModal';
import { useDateFormatter } from '../../components/ResidenceHistory';
import { Card } from '../../components/ui/Card';
import { SectionLabel } from '../../components/ui/SectionLabel';
import { currentMonthKey } from '../../lib/date';
import { normalizeMonthOrDay } from '../../lib/dateInput';
import { computeEquityBreakdown } from '../../lib/equity';
import { effectiveRemainingMonths, formatTerm } from '../../lib/loanTerm';
import { movedFollowers, oldLoanInterest, planMove, savingsAdjustment, sellableHomes, suggestedNewLoan, type MoveInput, type MovePlan } from '../../lib/move';
import { ownershipShares } from '../../lib/ownership';
import { isOpenResidence } from '../../lib/property';
import { priorLoanInterestOf } from '../../lib/rateHistory';
import { makeId } from '../../lib/savingsMigration';
import { parseLocaleNumber } from '../../lib/validators';

/** Completes the move planned in "Kjøpe & selge": asks for what the page does
 *  not know, shows every change, and writes it only when the user confirms. */
export default function CompleteMoveCard({ onDone }: { onDone?: () => void }) {
  const { t, lang, residences, assets, homeowner, transition, loan, balanceSnapshots, profile, region, completeMove, formatCurrencyShort: formatCurrency } = useFinance();
  const lp = t.loanPage;
  const m = lp.move;
  const fmtDate = useDateFormatter();
  const [step, setStep] = useState<'closed' | 'form' | 'confirm'>('closed');
  // What was typed, so "back" from the confirmation keeps it.
  const [values, setValues] = useState<Record<string, string>>({});
  // Planned again from the live data on each render, so a sync while the
  // confirmation is open cannot save an older history.
  const [draft, setDraft] = useState<{ input: MoveInput; ids: Parameters<typeof planMove>[3] } | null>(null);
  const [error, setError] = useState<string | undefined>();

  const state = { residences, assets, homeowner, transition, loan, snapshots: balanceSnapshots, profile, region };
  const homes = sellableHomes(residences);
  // Named in the form. A sale already recorded is shown, not asked for again.
  const only = homes.length === 1 ? homes[0] : undefined;
  const recorded = only && !isOpenResidence(only) ? only : undefined;
  const plan = step === 'confirm' && draft ? planMove(state, draft.input, currentMonthKey(), draft.ids) : null;

  const open = () => {
    setValues({
      soldId: only?.id ?? '',
      moveOutDate: recorded?.moveOutDate || '',
      salePrice: '',
      address: '',
      moveInDate: '',
      purchasePrice: String(loan.kjoepesum),
      loanAmount: String(suggestedNewLoan(state)),
      priorInterest: '',
    });
    setError(undefined);
    setStep('form');
  };

  /** What the app works out for the old loan with the date typed so far. */
  const priorHint = (typed: Record<string, string>) => {
    // A sale already recorded has no date field in the form.
    const end = normalizeMonthOrDay({ ...values, ...typed }.moveOutDate, 'day')?.slice(0, 7);
    if (!end || end > currentMonthKey()) return m.priorInterestHint;
    const amount = oldLoanInterest(state, end, currentMonthKey());
    return amount === undefined ? m.priorInterestUnknown : m.priorInterestAuto.replace('{amount}', formatCurrency(amount));
  };

  const fields: ModalField[] = [
    ...(homes.length > 1
      ? [{ key: 'soldId', label: m.soldHome, type: 'select' as const, options: [{ value: '', label: m.pickHome }, ...homes.map(h => ({ value: h.id, label: h.address }))] }]
      : []),
    ...(recorded ? [] : [{ key: 'moveOutDate', label: m.moveOut, type: 'monthpicker' as const, pickerMode: 'day' as const, placeholder: '2024-09-01' }]),
    ...(recorded?.salePrice != null ? [] : [{ key: 'salePrice', label: m.salePrice, type: 'number' as const, hint: m.salePriceHint }]),
    // A new home already in the history is picked, not entered again.
    { key: 'address', label: m.newAddress, type: 'text' as const, placeholder: lp.propertyAddressPlaceholder, suggestions: homes.length > 1 ? homes.map(h => h.address) : undefined },
    { key: 'moveInDate', label: m.moveIn, type: 'monthpicker' as const, pickerMode: 'day' as const, placeholder: '2024-09-01' },
    { key: 'purchasePrice', label: lp.propertyPurchasePrice, type: 'number' as const, hint: m.purchasePriceHint },
    { key: 'loanAmount', label: m.newLoan, type: 'number' as const, hint: m.newLoanHint },
    { key: 'priorInterest', label: lp.priorInterest, type: 'number' as const, hintFor: priorHint },
  ].map(f => ({ ...f, value: values[f.key] ?? '' }));

  const review = (typed: Record<string, string>) => {
    const vals = { ...values, ...typed };
    setValues(vals);
    const input: MoveInput = {
      soldId: vals.soldId || undefined,
      moveOutDate: vals.moveOutDate,
      salePrice: vals.salePrice.trim() ? parseLocaleNumber(vals.salePrice, lang) : null,
      address: vals.address,
      moveInDate: vals.moveInDate,
      purchasePrice: parseLocaleNumber(vals.purchasePrice, lang),
      loanAmount: parseLocaleNumber(vals.loanAmount, lang),
      ...(vals.priorInterest.trim() ? { priorLoanInterest: parseLocaleNumber(vals.priorInterest, lang) } : {}),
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
        <SectionLabel as="h2">{m.title}</SectionLabel>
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
        <EditModal
          title={m.title}
          fields={fields}
          error={error}
          header={only && (
            <div className="text-[13px] text-[var(--text-1)] space-y-1">
              <div className="text-[12px] text-[var(--text-2)]">{m.soldHome}</div>
              <div className="font-medium">{only.address}</div>
              {recorded && (
                <p className="text-[12px] text-[var(--text-2)]">{soldText(recorded, m, fmtDate, formatCurrency)}. {m.soldRecorded}</p>
              )}
            </div>
          )}
          saveLabel={m.next}
          onSave={review}
          onCancel={() => setStep('closed')}
        />
      )}
      {plan?.ok && (
        <EditModal
          title={m.confirmTitle}
          fields={[]}
          header={<MoveChanges plan={plan} />}
          saveLabel={m.confirm}
          cancelLabel={m.back}
          onSave={() => { completeMove(plan); setStep('closed'); onDone?.(); }}
          onCancel={() => setStep('form')}
        />
      )}
    </Card>
  );
}

type MoveText = ReturnType<typeof useFinance>['t']['loanPage']['move'];

const soldText = (r: Residence, m: MoveText, fmtDate: (key?: string | null) => string, formatCurrency: (n: number) => string) =>
  (r.salePrice != null ? m.soldLinePrice : m.soldLine)
    .replace('{date}', fmtDate(r.moveOutDate)).replace('{amount}', formatCurrency(Math.round(r.salePrice ?? 0)));

/** Every change the plan makes, before and after. */
function MoveChanges({ plan: p }: { plan: MovePlan }) {
  const { t, assets, homeowner, transition, loan, netWorth, fixedExpenses, debts, housingMode, formatCurrencyShort: formatCurrency } = useFinance();
  const lp = t.loanPage;
  const m = lp.move;
  const fmtDate = useDateFormatter();
  const { fmtPct } = usePct();
  const money = (n: number) => formatCurrency(Math.round(n));
  const month = currentMonthKey();
  const term = (h: typeof homeowner) => formatTerm(effectiveRemainingMonths(h, month), { years: lp.yearsSuffix, months: lp.monthsSuffix });
  const loanType = (h: typeof homeowner) => (h.loanType === 'serial' ? lp.loanTypeSerial : lp.loanTypeAnnuity);
  const pct = (n: number) => fmtPct(n, 2);
  const priorInterest = (h: typeof homeowner) => {
    const kr = priorLoanInterestOf(h, Number(month.slice(0, 4)));
    return kr === undefined ? lp.priorInterestMissing : money(kr);
  };
  const before = ownershipShares(assets, month);
  const after = ownershipShares({ coOwners: p.coOwners }, month);
  const rows: [string, string, string][] = [
    [m.houseValue, money(assets.houseValue), money(p.houseValue)],
    [t.currentMortgageBalance, money(assets.houseDebt), money(p.houseDebt)],
    [t.originalLoanAmount, money(homeowner.originalLoanAmount), money(p.homeowner.originalLoanAmount)],
    [lp.nominalRate, pct(homeowner.rente), pct(p.homeowner.rente)],
    [t.yearsRemaining, term(homeowner), term(p.homeowner)],
    ...(homeowner.loanType !== p.homeowner.loanType ? [[lp.loanType, loanType(homeowner), loanType(p.homeowner)] as [string, string, string]] : []),
    ...(homeowner.rateHistory ?? []).map(r => [lp.pastRateUntil.replace('{month}', fmtDate(r.until)), pct(r.ratePct), '–'] as [string, string, string]),
    [lp.termFee, money(homeowner.termingebyr), money(p.homeowner.termingebyr)],
    [lp.balanceAsOf, fmtDate(homeowner.currentMortgageBalanceAsOf) || '–', fmtDate(p.homeowner.currentMortgageBalanceAsOf)],
    [lp.loanStartDate, fmtDate(homeowner.startDate) || '–', fmtDate(p.homeowner.startDate) || '–'],
    [lp.priorInterest, priorInterest(homeowner), priorInterest(p.homeowner)],
    [lp.accountLabel, homeowner.accountLabel || '–', p.homeowner.accountLabel || '–'],
    ...(homeowner.notifiedRate ? [[lp.notifiedRate, pct(homeowner.notifiedRate), '–'] as [string, string, string]] : []),
    ...((assets.coOwners?.length || p.coOwners.length) ? [
      [m.myShare, pct(before.own * 100), pct(after.own * 100)],
      [m.myDebtShare, pct(before.debt * 100), pct(after.debt * 100)],
    ] as [string, string, string][] : []),
    [m.mode, { first_buyer: t.housingModeFirstBuyer, homeowner: t.housingModeHomeowner, transitioning: t.housingModeTransitioning }[housingMode], t.housingModeHomeowner],
  ];
  const owners = [
    ...(assets.coOwners ?? []).flatMap(c => {
      const now = p.coOwners.find(x => x.id === c.id);
      if (!now) return [m.coOwnerDropped.replace('{name}', c.name)];
      if (now.until === c.until) return [];
      return [(now.until ? m.coOwnerEnds : m.coOwnerStays).replace('{name}', c.name).replace('{month}', fmtDate(now.until ?? c.until))];
    }),
    ...p.coOwners.filter(c => !assets.coOwners?.some(x => x.id === c.id))
      .map(c => m.coOwnerNew.replace('{name}', c.name).replace('{pct}', String(c.ownershipPct)).replace('{month}', fmtDate(c.since))),
  ];
  const followers = movedFollowers(fixedExpenses, p, debts, month).filter((e, i) => e !== fixedExpenses[i])
    .map(e => (e.followsLoan ? m.followerNew : lp.followerStops).replace('{name}', e.name).replace('{amount}', money(e.amount)));
  // The same helper as the net worth on every page; only the home's equity changes.
  const equity = (a: Assets) => computeEquityBreakdown(a, month).totalEquity;
  const netWorthAfter = netWorth - equity(assets)
    + equity({ ...assets, houseValue: p.houseValue, houseDebt: p.houseDebt, coOwners: p.coOwners });
  const toSavings = savingsAdjustment({ assets, homeowner, transition, loan }, p, month);
  const savingsLine = toSavings === null ? m.savingsUnknown
    : toSavings === 0 ? m.savingsNone
      : (toSavings > 0 ? m.savingsAdd : m.savingsTake).replace('{amount}', money(Math.abs(toSavings)));
  const soldKept = p.soldBefore.moveOutDate === p.sold.moveOutDate && (p.soldBefore.salePrice ?? null) === p.sold.salePrice;
  return (
    <div className="space-y-4 text-[13px] text-[var(--text-1)]">
      <div className="space-y-2">
        <SectionLabel>{m.historyHeading}</SectionLabel>
        <div><span className="font-medium">{p.sold.address}</span><div className="text-[12px] text-[var(--text-2)]">{soldText(p.sold, m, fmtDate, formatCurrency)}{soldKept && `. ${m.soldKept}`}</div></div>
        <div>
          <span className="font-medium">{p.home.address}</span>
          <div className="text-[12px] text-[var(--text-2)]">
            {m.newLine.replace('{date}', fmtDate(p.home.moveInDate)).replace('{amount}', money(p.houseValue))}
          </div>
          {p.homeBefore && (
            <div className="text-[12px] text-[var(--text-2)]">
              {m.homeWas.replace('{date}', fmtDate(p.homeBefore.moveInDate) || '–')
                .replace('{amount}', p.homeBefore.purchasePrice != null ? money(p.homeBefore.purchasePrice) : '–')}
            </div>
          )}
        </div>
      </div>
      <div className="space-y-2">
        <SectionLabel>{m.currentHeading}</SectionLabel>
        {rows.map(([label, a, b]) => <Change key={label} label={label} from={a} to={b} same={m.same} />)}
        {owners.map((line, i) => <p key={i}>{line}</p>)}
        {followers.map(line => <p key={line}>{line}</p>)}
        {p.spouseMarkLost && <p style={{ color: 'var(--warning)' }}>{m.markSpouseAgain}</p>}
        <p className="text-[12px] text-[var(--text-2)]">
          {m.loanSource.replace('{card}', t.newHouseCard)} {m.paydownRestart.replace('{chart}', t.charts.paydownTitle).replace('{month}', fmtDate(month))}
        </p>
      </div>
      <div className="space-y-2">
        <SectionLabel>{m.netWorthHeading}</SectionLabel>
        <Change label={m.netWorthNow} from={money(netWorth)} to={money(netWorthAfter)} same={m.same} />
        <p>{savingsLine}</p>
        {toSavings !== null && <p className="text-[12px] text-[var(--text-2)]">{m.savingsBasis}</p>}
      </div>
      <p className="text-[12px] text-[var(--text-2)]">{m.unchanged}</p>
    </div>
  );
}

function Change({ label, from, to, same }: { label: string; from: string; to: string; same: string }) {
  return (
    <div>
      <div className="text-[12px] text-[var(--text-2)]">{label}</div>
      <div className="font-mono flex items-center gap-1.5 flex-wrap">
        <span>{from}</span>
        {from === to
          ? <span className="font-sans text-[12px] text-[var(--text-2)]">({same})</span>
          : <><ArrowRight size={12} className="text-[var(--text-3)] shrink-0" aria-hidden="true" /><span>{to}</span></>}
      </div>
    </div>
  );
}
