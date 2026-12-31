import { useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { useBalanceAges } from '../hooks/useBalanceAges';
import { growthSuggestion, type BalanceAge, type BalanceRef } from '../lib/balanceStaleness';
import { withForeignAmount } from '../lib/foreignPension';
import { parseLocaleNumber } from '../lib/validators';
import { currentMonthKey } from '../lib/date';
import { keepSerialPrincipal } from '../lib/debt';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { Button } from './ui/Button';
import { ProvenanceBadge } from './ui/ProvenanceBadge';
import EditModal from './EditModal';
import { intlLocale } from '../i18n/locale';

// The monthly reconcile prompt. Lists each typed-in balance that has not changed
// or been confirmed for longer than its kind allows (src/lib/balanceStaleness.ts),
// with a one-click "still correct" and an edit. A growing balance also shows what
// it would be at its expected return; the user picks that figure or not, it
// never posts by itself. Hidden when nothing is stale.
export default function BalanceCheckCard() {
  const {
    t, lang, formatCurrency, debts, setDebts, updateAsset, updateSavingsAccount, pension, updatePension, markTouched, currentMortgage,
  } = useFinance();
  const bc = t.balanceCheck;
  const ages = useBalanceAges();
  const [editing, setEditing] = useState<BalanceAge | null>(null);
  const [error, setError] = useState('');

  const stale = [...ages.values()].filter(a => a.stale);
  if (stale.length === 0 && !editing) return null;

  const labelOf = (ref: BalanceRef): string => {
    switch (ref.type) {
      case 'asset':
        return {
          portfolio: t.portfolio, crypto: t.cryptoPortfolio, bsu: t.bsu, bufferAccount: t.bufferAccount,
          houseValue: t.houseValue, houseDebt: t.houseDebt,
        }[ref.key];
      case 'pension':
        return { otpBalance: t.otpBalance, ipsBalance: t.ipsBalance, pkbBalance: t.pkbBalance }[ref.key];
      default:
        return ref.name;
    }
  };

  // "Stemmer", "Bruk" and an edit all go through the same setter, so a confirmed
  // mortgage also gets its as-of month. The path is stamped also when the value
  // is unchanged: a confirmation is a fresh reading.
  const write = (b: BalanceAge, value: number) => {
    const ref = b.ref;
    if (ref.type === 'asset') updateAsset(ref.key, value);
    else if (ref.type === 'savingsAccount') updateSavingsAccount(ref.id, { balance: value });
    else if (ref.type === 'pension') updatePension(ref.key, value);
    else if (ref.type === 'foreignPension') updatePension('foreignPensions', withForeignAmount(pension.foreignPensions, ref.id, value));
    else setDebts(debts.map(d => (d.id === ref.id ? keepSerialPrincipal(d, { ...d, balance: value }, currentMonthKey()) : d)));
    markTouched(b.path);
  };

  const suggestionFor = (b: BalanceAge) => growthSuggestion(b.value, b.growthPct, b.monthsOld);
  const suggestionText = (b: BalanceAge, amount: number) => bc.suggestion
    .replace('{rate}', new Intl.NumberFormat(intlLocale(lang)).format(b.growthPct ?? 0))
    .replace('{amount}', formatCurrency(amount));

  const save = (values: Record<string, string>, changed: (key: string) => boolean) => {
    if (!editing) return;
    const n = parseLocaleNumber(values.value, lang);
    if (!Number.isFinite(n) || n < 0) {
      setError(bc.invalid);
      return;
    }
    // Left as shown = confirmed as it is now: a posting can have moved it meanwhile.
    write(editing, changed('value') ? n : ages.get(editing.path)?.value ?? n);
    setError('');
    setEditing(null);
  };

  return (
    <>
      {stale.length > 0 && (
        <Card padding="md" className="md:col-span-12">
          <SectionLabel as="h2" icon={<ClipboardCheck />}>{bc.title}</SectionLabel>
          <p className="mt-2 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>{bc.intro}</p>
          <ul className="mt-3">
            {stale.map(b => {
              const suggestion = suggestionFor(b);
              return (
                <li key={b.path} className="py-3 border-b border-[var(--border)] last:border-0">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                      <span className="text-[13px] font-medium [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>{labelOf(b.ref)}</span>
                      <ProvenanceBadge staleMonths={b.monthsOld} />
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="text-[13px] font-mono font-medium whitespace-nowrap" style={{ color: 'var(--text-1)' }}>
                        {formatCurrency(b.value)}
                      </span>
                      <Button size="sm" variant="secondary" onClick={() => write(b, b.value)}>{bc.confirm}</Button>
                      <Button size="sm" variant="ghost" onClick={() => { setError(''); setEditing(b); }}>{bc.edit}</Button>
                    </span>
                  </div>
                  {suggestion !== null && (
                    <p className="mt-1 text-[11.5px] flex flex-wrap items-center gap-x-2" style={{ color: 'var(--text-3)' }}>
                      <span>{suggestionText(b, suggestion)}</span>
                      <button
                        type="button"
                        onClick={() => write(b, suggestion)}
                        className="font-medium transition-opacity hover:opacity-80"
                        style={{ color: 'var(--accent)' }}
                      >
                        {bc.useSuggestion.replace('{amount}', formatCurrency(suggestion))}
                      </button>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {editing && (
        <EditModal
          title={labelOf(editing.ref)}
          fields={[{
            key: 'value',
            label: labelOf(editing.ref),
            type: 'number',
            value: String(editing.value),
            hint: (() => {
              const s = suggestionFor(editing);
              const { ref } = editing;
              const keepsTerm = ref.type === 'asset' && ref.key === 'houseDebt' && currentMortgage.loanType === 'serial';
              return [s !== null && suggestionText(editing, s), keepsTerm && t.loanPage.serialBalanceHint].filter(Boolean).join(' ') || undefined;
            })(),
          }]}
          error={error}
          saveLabel={t.save}
          onSave={save}
          onCancel={() => { setError(''); setEditing(null); }}
        />
      )}
    </>
  );
}
