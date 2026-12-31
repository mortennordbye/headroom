import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { parseTableNumber, trekkYear, type TaxCard, type PayPeriod } from '../lib/forskuddstrekk';
import { taxCardYearMonths } from '../lib/taxCardYear';
import { parseLocaleNumber } from '../lib/validators';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { FitText } from './ui/FitText';
import { SegmentedControl } from './ui/SegmentedControl';
import { intlLocale } from '../i18n/locale';
import { Button } from './ui/Button';

type Mode = 'none' | 'table' | 'percent';

const draftFor = (card: TaxCard | null, locale: string): string =>
  card?.kind === 'table' ? card.table : card?.kind === 'percent' ? card.pct.toLocaleString(locale) : '';

/**
 * Skattekort editor + what is withheld month by month this year: a month with
 * a payslip shows what was really withheld, the others what the card would
 * withhold. The year's result is the restskatt card's (same months). Norwegian
 * region only. This year's budget income follows the same card
 * (`derivedNetMonthlyFor`). `onImport` shows the Skatteetaten import button
 * in the header (the Salary page passes it when the restskatt card is hidden).
 */
export function TaxCardSection({ onImport }: { onImport?: () => void } = {}) {
  const {
    t, lang, formatCurrency, taxCard, setTaxCard,
    salaries, jobs, bonuses, overtime, holidayPayFor, payslips,
  } = useFinance();
  const sp = t.salaryPage;
  const inputId = useId();
  const year = new Date().getFullYear();
  const currentMonth = new Date().getMonth() + 1;
  const locale = intlLocale(lang);
  const [mode, setMode] = useState<Mode>(taxCard?.kind ?? 'none');
  const [draft, setDraft] = useState(draftFor(taxCard, locale));
  const [error, setError] = useState<string | null>(null);
  const storedPeriod: PayPeriod = taxCard?.kind === 'table' ? taxCard.period ?? 'month' : 'month';
  const [period, setPeriod] = useState<PayPeriod>(storedPeriod);
  // Only a typed value or Enter saves the stored card again: a plain focus and
  // blur would otherwise stamp last year's card with this year and hide the
  // "enter this year's card" warning. Typing the same number, or Enter, is how
  // the user keeps last year's card for this year. Every path that puts a
  // draft back without typing clears it.
  const typed = useRef(false);
  // Re-sync when the stored card changes from outside (load, import, undo).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { typed.current = false; setMode(taxCard?.kind ?? 'none'); setDraft(draftFor(taxCard, locale)); setPeriod(storedPeriod); setError(null); }, [taxCard, locale, storedPeriod]);

  const changePeriod = (p: PayPeriod) => {
    setPeriod(p);
    if (taxCard?.kind === 'table') setTaxCard({ ...taxCard, period: p });
  };

  // The stored card only changes on a valid commit or an explicit "none", so
  // switching between table and percent to look doesn't throw it away.
  const changeMode = (m: Mode) => {
    if (m === mode) return;
    setMode(m);
    typed.current = false;
    setDraft(m === taxCard?.kind ? draftFor(taxCard, locale) : '');
    setError(null);
    if (m === 'none') setTaxCard(null);
  };

  const commit = (confirm = false) => {
    // An emptied field (mid-retype) saves nothing; "none" is how a card is removed.
    if (draft.trim() === '') { typed.current = false; setError(null); return; }
    if (!confirm && !typed.current && mode === taxCard?.kind && draft === draftFor(taxCard, locale)) { setError(null); return; }
    typed.current = false;
    if (mode === 'table') {
      if (!parseTableNumber(draft)) { setError(sp.taxCardInvalidTable); return; }
      setError(null);
      setTaxCard({ kind: 'table', table: draft.trim(), period, year });
    } else if (mode === 'percent') {
      const pct = parseLocaleNumber(draft, lang);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) { setError(sp.taxCardInvalidPercent); return; }
      setError(null);
      setTaxCard({ kind: 'percent', pct, year });
    }
  };

  const stale = taxCard != null && taxCard.year !== year;
  const noSalary = taxCard != null && !stale && salaries.length === 0;
  const summary = useMemo(() => {
    if (!taxCard || taxCard.year !== year) return null;
    const card = taxCardYearMonths({ card: taxCard, salaries, jobs, bonuses, overtime, holiday: holidayPayFor(year) });
    if (!card.some((c) => c.gross > 0)) return null;
    const slipFor = (i: number) => payslips[`${year}-${String(i + 1).padStart(2, '0')}`];
    const months = card.map((c, i) => {
      const slip = slipFor(i);
      return slip ? { withheld: slip.tax, net: slip.net, fromCard: false } : { withheld: c.withheld, net: c.gross - c.withheld, fromCard: true };
    });
    const now = months[currentMonth - 1];
    return { months, thisWithheld: now.withheld, thisNet: now.net };
  }, [taxCard, salaries, jobs, bonuses, overtime, year, currentMonth, holidayPayFor, payslips]);

  const evenSpread = taxCard?.kind === 'percent' || (taxCard?.kind === 'table' && parseTableNumber(taxCard.table)?.twelveMonths);
  const monthLabel = (i: number) => new Date(year, i, 1).toLocaleString(locale, { month: 'short' });

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[var(--border)]">
        <div className="flex-1 min-w-[200px]">
          <SectionLabel as="h2">{sp.taxCardTitle}</SectionLabel>
          <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{sp.taxCardDesc}</p>
        </div>
        {onImport && <Button variant="ghost" size="sm" className="shrink-0" onClick={onImport}>{sp.skatteetaten.importButton}</Button>}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl<Mode>
          ariaLabel={sp.taxCardTitle}
          value={mode}
          onChange={changeMode}
          items={[
            { value: 'none', label: sp.taxCardNone },
            { value: 'table', label: sp.taxCardTable },
            { value: 'percent', label: sp.taxCardPercent },
          ]}
        />
        {mode !== 'none' && (
          <div className="inline-flex items-center gap-2 h-8 px-3 rounded-[6px] border border-[var(--border)]">
            <label htmlFor={inputId} className="text-[11px] font-semibold uppercase tracking-[0.1em] shrink-0" style={{ color: 'var(--text-2)' }}>
              {mode === 'table' ? sp.taxCardTableLabel : sp.taxCardPercentLabel}
            </label>
            <input
              id={inputId}
              type="text"
              inputMode={mode === 'table' ? 'numeric' : 'decimal'}
              value={draft}
              placeholder={mode === 'table' ? '8130' : '30'}
              aria-invalid={error != null}
              onChange={(e) => { typed.current = true; setDraft(e.target.value); }}
              onBlur={() => commit()}
              onKeyDown={(e) => { if (e.key === 'Enter') commit(true); }}
              className="w-16 h-6 text-center rounded-[4px] border border-[var(--border)] bg-[var(--bg-raised)] text-[13px] font-mono text-[var(--text-1)] outline-none focus:ring-2 focus:ring-[var(--positive)] placeholder:text-[var(--text-3)]"
            />
          </div>
        )}
        {mode === 'table' && (
          <SegmentedControl<PayPeriod>
            ariaLabel={sp.taxCardPeriod}
            value={period}
            onChange={changePeriod}
            items={[
              { value: 'month', label: sp.taxCardPeriodMonth },
              { value: '14d', label: sp.taxCardPeriod14d },
              { value: 'week', label: sp.taxCardPeriodWeek },
            ]}
          />
        )}
      </div>
      {error && <p role="alert" className="text-[12px]" style={{ color: 'var(--negative)' }}>{error}</p>}
      {stale && taxCard && (
        <p className="text-[12px]" style={{ color: 'var(--warning)' }}>{sp.taxCardStale.replace('{year}', String(taxCard.year))}</p>
      )}
      {noSalary && <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{sp.taxCardNoSalary}</p>}

      {summary && taxCard?.kind === mode && (
        <>
          <div className="grid grid-cols-2 gap-3 text-[13px]">
            <div className="min-w-0">
              <SectionLabel className="mb-1">{sp.taxCardThisMonth}</SectionLabel>
              <FitText className="font-mono font-semibold text-[var(--text-1)]">{formatCurrency(Math.round(summary.thisWithheld))}</FitText>
            </div>
            <div className="min-w-0">
              <SectionLabel className="mb-1">{sp.taxCardNetThisMonth}</SectionLabel>
              <FitText className="font-mono font-semibold text-[var(--text-1)]">{formatCurrency(Math.round(summary.thisNet))}</FitText>
            </div>
          </div>
          <ol className="grid grid-cols-4 md:grid-cols-12 gap-2">
            {summary.months.map((m, i) => (
              <li
                key={i}
                className="min-w-0 rounded-[6px] border px-2 py-1.5"
                style={{
                  borderColor: i === currentMonth - 1 ? 'var(--accent)' : m.fromCard ? 'var(--warning)' : 'var(--border)',
                  borderStyle: m.fromCard ? 'dashed' : 'solid',
                }}
              >
                <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>{monthLabel(i)}</div>
                <FitText className="font-mono text-[12px] text-[var(--text-1)]">{formatCurrency(Math.round(m.withheld))}</FitText>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-4 text-[11px]" style={{ color: 'var(--text-3)' }}>
            <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="inline-block w-3 h-3 rounded-[3px] border border-solid" style={{ borderColor: 'var(--border)' }} />{sp.taxCardLegendPaid}</span>
            <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="inline-block w-3 h-3 rounded-[3px] border border-dashed" style={{ borderColor: 'var(--warning)' }} />{sp.taxCardLegendCard}</span>
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>
            {sp.taxCardPayslipNote} {evenSpread ? sp.taxCardNoteEven : sp.taxCardNoteSplit.replace('{year}', String(trekkYear(taxCard?.year)))} {sp.taxCardBudgetNote}
          </p>
        </>
      )}
    </Card>
  );
}
