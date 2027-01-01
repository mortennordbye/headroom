// How the owner uses a second home, and in plain words what that does to the tax.
// Only the questions the chosen use needs are shown (rules: src/lib/secondHome.ts).
import type { ReactNode } from 'react';
import { useFinance } from '../../context/FinanceContext';
import { NumberRow } from '../../components/ui/NumberRow';
import { SpouseAssumedNote } from '../../components/SpouseAssumedNote';
import { SegmentedControl, type SegItem } from '../../components/ui/SegmentedControl';
import { lettingTaxParams, taxYearNow } from '../../lib/norwegianTax';
import { activeCoOwners, ownershipShares } from '../../lib/ownership';
import { taxedAsSpouses } from '../../lib/spouse';
import {
  HOME_USE_MAX, letMonthsOf, ownSharePctOf, holidayYearsOf, livedMonthsOf, taxOnNet,
  type ScenarioTax, type SecondHomeScenario,
} from '../../lib/secondHome';

interface FieldProps {
  scenario: SecondHomeScenario;
  set: (patch: Partial<Omit<SecondHomeScenario, 'id'>>) => void;
}

function Choice<V extends string>({ label, value, items, onChange }: {
  label: string; value: V; items: SegItem<V>[]; onChange: (v: V) => void;
}) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-3)' }}>{label}</div>
      <SegmentedControl ariaLabel={label} value={value} items={items} onChange={onChange} />
    </div>
  );
}

/** The choices above the rent fields. */
export function HomeUseChoices({ scenario: s, set }: FieldProps) {
  const u = useFinance().t.boligPage.use;
  return (
    <div className="flex flex-wrap gap-4">
      <Choice label={u.homeUse} value={s.homeUse ?? 'let'} onChange={(homeUse) => set({ homeUse })}
        items={[{ value: 'let', label: u.let }, { value: 'own', label: u.own }, { value: 'holiday', label: u.holiday }]} />
      {s.homeUse === 'own' && (
        <>
          <Choice label={u.letScope} value={s.letScope ?? 'part'} onChange={(letScope) => set({ letScope })}
            items={[{ value: 'part', label: u.part }, { value: 'whole', label: u.whole }]} />
          <Choice label={u.letTerm} value={s.letTerm ?? 'long'} onChange={(letTerm) => set({ letTerm })}
            items={[{ value: 'long', label: u.long }, { value: 'short', label: u.short }]} />
        </>
      )}
    </div>
  );
}

const limit = (v: number, key: keyof typeof HOME_USE_MAX) => Math.min(HOME_USE_MAX[key], Math.max(0, v));

/** The number fields that go with the rent. */
export function HomeUseRentFields({ scenario: s, set }: FieldProps) {
  const { t } = useFinance();
  const u = t.boligPage.use;
  if (s.homeUse !== 'own' && s.homeUse !== 'holiday') return null;
  return (
    <>
      <NumberRow label={u.letMonths} value={letMonthsOf(s)} onCommit={(v) => set({ letMonths: limit(v, 'letMonths') })} suffix={u.months} />
      {s.homeUse === 'own' && s.letScope !== 'whole' && (
        <NumberRow label={u.ownShare} value={ownSharePctOf(s)} onCommit={(v) => set({ ownSharePct: limit(v, 'ownSharePct') })} suffix="%" />
      )}
    </>
  );
}

/** The time of own use that decides the tax on a sale. */
export function HomeUseSaleField({ scenario: s, set }: FieldProps) {
  const { t } = useFinance();
  const u = t.boligPage.use;
  return s.homeUse === 'holiday'
    ? <NumberRow label={u.holidayYears} value={holidayYearsOf(s)} onCommit={(v) => set({ holidayYears: limit(v, 'holidayYears') })} suffix={t.boligPage.years} />
    : <NumberRow label={u.livedMonths} value={livedMonthsOf(s)} onCommit={(v) => set({ livedMonths: limit(v, 'livedMonths') })} onBlank={() => set({ livedMonths: undefined })} suffix={u.months} />;
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-[11px] leading-[1.5] -mt-1" style={{ color: 'var(--text-3)' }}>{children}</p>
);

/** Why the rent is taxed or not, and what happens to a loss. */
export function RentTaxNote({ tax }: { tax: ScenarioTax['rent'] }) {
  const { t, formatCurrency } = useFinance();
  const w = t.boligPage.use.rentWhy;
  const P = lettingTaxParams(taxYearNow());
  const text = {
    net: w.net, netAllYear: w.netAllYear, ownHalf: w.ownHalf,
    ownUnderLimit: w.ownUnderLimit(formatCurrency(P.ownHomeLimit)),
    ownOverLimit: w.ownOverLimit(formatCurrency(P.ownHomeLimit)),
    flatFree: w.flatFree(formatCurrency(P.flatRateFree)),
    flatTaxed: w.flatTaxed(formatCurrency(P.flatRateFree), P.flatRateShare * 100),
  }[tax.rule];
  const net = tax.taxableRent - tax.interest;
  const carried = net < 0 && taxOnNet(net) < tax.tax - 0.5;
  return <Note>{text}{net < 0 ? ` ${carried ? w.lossCarried : w.loss}` : ''}</Note>;
}

/** How the home is valued: `wealth.rule`, the same rule the figure uses. */
export function WealthTaxNote({ scenario: s, wealth }: { scenario: SecondHomeScenario; wealth: ScenarioTax['wealth'] }) {
  const { t, region, profile, assets } = useFinance();
  const w = t.boligPage.use.wealthWhy;
  const married = taxedAsSpouses(profile, region);
  const onlyLet = s.homeUse !== 'own' && s.homeUse !== 'holiday';
  const movesIn = wealth.rule === 'primary' && wealth.fromBalances;
  // Others own a part of today's home and none is marked as the spouse. Not `spouseNotMarked`:
  // that one is about the loan, and a co-owner can have no part of it.
  const spouseUnmarked = married && movesIn && ownershipShares(assets).own < 1 && !activeCoOwners(assets.coOwners).some((c) => c.spouse);
  return (
    <>
    <Note>
      {wealth.fromBalances ? `${married ? w.couple : w.single} ` : ''}
      {w[wealth.rule]}{onlyLet ? ` ${w.cabin}` : ''}{movesIn ? ` ${w.oldHome}` : ''}{spouseUnmarked ? ` ${w.markSpouse}` : ''}
    </Note>
    {wealth.fromBalances && <SpouseAssumedNote className="text-[11px] leading-[1.5]" />}
    </>
  );
}

/** Why a gain is taxed or not, or whether a loss can be deducted. */
export function SaleTaxNote({ scenario: s, sale }: { scenario: SecondHomeScenario; sale: ScenarioTax['sale'] }) {
  const { t, lang } = useFinance();
  const w = t.boligPage.use.saleWhy;
  const months = (n: number) => n.toLocaleString(lang === 'nb' ? 'nb-NO' : 'en-GB', { maximumFractionDigits: 1 });
  const absence = s.livedMonths === undefined
    ? w.absence
    : w.ownNumber(months(livedMonthsOf(s)), months(letMonthsOf(s)), months(livedMonthsOf({ ...s, livedMonths: undefined })));
  const loss = sale.gain < 0;
  const taxed = sale.exemptShare < 1;
  return (
    <Note>
      {sale.rule === 'livedShare' ? w.livedShare(Math.round(sale.exemptShare * 100)) : w[sale.rule]}
      {loss ? ` ${taxed ? w.lossDeductible : w.lossNotDeductible}` : ''}
      {s.homeUse === 'own' && s.letScope === 'whole' ? ` ${absence}` : ''}
      {sale.rule === 'taxable' ? ` ${w.exceptions}` : ''}
    </Note>
  );
}
