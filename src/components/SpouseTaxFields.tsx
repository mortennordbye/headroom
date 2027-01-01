import { useFinance } from '../context/FinanceContext';
import { currentMonthKey } from '../lib/date';
import { coupleMortgageInterest } from '../lib/existingMortgage';
import { spouseDebtShare } from '../lib/ownership';
import { spouseNotMarked, taxedAsSpouses } from '../lib/spouse';
import { DraftNumberInput, SegmentedControl } from './ui';

const labelClass = 'block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2';
const inputClass = 'w-full rounded-[8px] px-3 h-10 text-[14px] tabular-nums outline-none border';
const inputStyle = { background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' };

/** Civil status in the profile card, and what a spouse changes in the user's
 *  own tax (src/lib/spouse.ts). Norwegian tax rules only. */
export function SpouseTaxFields() {
  const { t, region, profile, updateProfile, assets, currentMortgage, mortgageInterestFor, formatCurrency } = useFinance();
  if (region !== 'no') return null;
  const s = t.settings.spouseSection;
  const married = taxedAsSpouses(profile, region);
  const month = currentMonthKey();
  const spouseShare = spouseDebtShare(assets, month);
  const coupleInterest = coupleMortgageInterest(currentMortgage, spouseShare);
  // Without a chosen part the user deducts their own part of the loan's interest.
  const defaultPct = coupleInterest > 0 ? Math.round((coupleMortgageInterest(currentMortgage, 0) / coupleInterest) * 1000) / 10 : 0;
  const locked = spouseNotMarked(assets, month);
  // Locked, the user can have no part of the loan and still need the reason.
  const showInterest = coupleInterest > 0 || (locked && coupleMortgageInterest(currentMortgage, 1) > 0);

  return (
    <div className="mt-5 pt-4 border-t" style={{ borderColor: 'var(--border)' }}>
      <div className={labelClass} style={{ color: 'var(--text-2)' }}>{s.civilStatus}</div>
      <SegmentedControl
        role="radiogroup"
        bg="var(--surface-3)"
        ariaLabel={s.civilStatus}
        value={married ? 'married' : 'single'}
        onChange={(civilStatus) => updateProfile({ civilStatus })}
        items={[
          { value: 'single', label: s.single },
          { value: 'married', label: s.married },
        ]}
      />
      <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{s.civilStatusHint}</p>
      {married && (
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div>
            <label htmlFor="settings-spouse-wealth" className={labelClass} style={{ color: 'var(--text-2)' }}>{s.netWealth}</label>
            <DraftNumberInput
              id="settings-spouse-wealth"
              inputMode="text"
              value={profile.spouseNetWealth ?? null}
              onCommit={(spouseNetWealth) => updateProfile({ spouseNetWealth })}
              onBlank={() => updateProfile({ spouseNetWealth: undefined })}
              placeholder={s.netWealthUnknown}
              aria-describedby="settings-spouse-wealth-hint"
              className={inputClass}
              style={inputStyle}
            />
            <p id="settings-spouse-wealth-hint" className="mt-2 text-[12px]" style={{ color: 'var(--text-3)' }}>{s.netWealthHint}</p>
          </div>
          {showInterest && (
            <div>
              <label htmlFor="settings-interest-share" className={labelClass} style={{ color: 'var(--text-2)' }}>{s.interestShare}</label>
              <DraftNumberInput
                id="settings-interest-share"
                disabled={locked}
                value={locked ? null : profile.interestSharePct ?? null}
                onCommit={(interestSharePct) => updateProfile({ interestSharePct })}
                onBlank={() => updateProfile({ interestSharePct: undefined })}
                allow={(v) => v >= 0 && v <= 100}
                placeholder={locked ? undefined : s.interestShareDefault.replace('{pct}', String(defaultPct))}
                aria-describedby="settings-interest-share-hint"
                className={inputClass}
                style={inputStyle}
              />
              <p id="settings-interest-share-hint" className="mt-2 text-[12px]" style={{ color: locked ? 'var(--warning)' : 'var(--text-3)' }}>
                {locked ? s.markSpouse : s.interestShareHint
                  .replace('{total}', formatCurrency(Math.round(coupleInterest)))
                  .replace('{mine}', formatCurrency(Math.round(mortgageInterestFor(Number(month.slice(0, 4))) - (currentMortgage.priorLoanInterest ?? 0))))}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
