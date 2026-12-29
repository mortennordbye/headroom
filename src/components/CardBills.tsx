import { useMemo } from 'react';
import { format } from 'date-fns';
import { useFinance, type Debt } from '../context/FinanceContext';
import { cardStatus, type CardBill } from '../lib/cardBills';
import { dateFnsLocale } from '../i18n/locale';
import { ProgressBar } from './ui/ProgressBar';

const BILLS_SHOWN = 3;

function Figure({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="text-[11px]" style={{ color: 'var(--text-3)' }}>{label}</div>
      <div className="mt-0.5 text-[14px] font-mono font-medium" style={{ color: 'var(--text-1)' }}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-3)' }}>{sub}</div>}
    </div>
  );
}

/** A linked card under its debt row: what is used of the limit, the next bill, and the last bills. */
export function CardBills({ card }: { card: Debt }) {
  const { t, lang, dailyTransactions, internalTransferIds, accountLabels, formatCurrencyShort } = useFinance();
  const d = t.debt;
  const today = format(new Date(), 'yyyy-MM-dd');
  const status = useMemo(
    () => cardStatus(card, dailyTransactions, internalTransferIds, accountLabels, today),
    [card, dailyTransactions, internalTransferIds, accountLabels, today],
  );
  if (!status) return <p className="mt-2 ml-[15px] text-[12px]" style={{ color: 'var(--text-3)' }}>{d.cardNoRows}</p>;

  const locale = dateFnsLocale(lang);
  const show = (day: string, pattern: string) => format(new Date(`${day}T00:00:00`), pattern, { locale });
  const date = (day: string) => show(day, t.reminders.dayFormat);
  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const byMonth = !card.closingDay;
  const period = (p: { start: string; close: string }) => (byMonth
    ? d.cardMonth.replace('{month}', show(p.close, 'LLLL'))
    : d.cardPeriod.replace('{from}', date(p.start)).replace('{to}', date(p.close)));
  const due = (day: string | null) => (day ? `, ${d.cardDue.replace('{date}', date(day))}` : '');

  const { unpaid, open } = status;
  const next = unpaid
    ? { label: d.cardBillToPay, value: formatCurrencyShort(unpaid.remaining), sub: period(unpaid) + due(unpaid.due) }
    : { label: d.cardNextBill, value: d.cardSoFar.replace('{amount}', formatCurrencyShort(Math.max(0, open.amount))), sub: period(open) + due(open.due) };
  const over = status.left !== null && status.used > (card.creditLimit ?? 0);

  const stateText = (b: CardBill) => {
    if (b.state === 'paid') return d.cardPaid.replace('{date}', date(b.paidOn ?? b.close));
    if (b.state === 'late') return d.cardLate.replace('{date}', date(b.due!));
    if (b.state === 'part') return d.cardPart.replace('{amount}', formatCurrencyShort(b.remaining));
    return b.due ? d.cardWaiting.replace('{date}', date(b.due)) : d.cardWaitingNoDay;
  };
  const bills = status.bills.filter((b) => b.state !== 'none').slice(0, BILLS_SHOWN);

  return (
    <div className="mt-3 mb-1 ml-[15px]">
      {status.usedPct !== null && (
        <ProgressBar pct={status.usedPct} color={over ? 'var(--negative)' : 'var(--slate)'} heightClass="h-1.5" minFillPx={3} />
      )}
      <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Figure
          label={status.left === null ? d.cardUsed : d.cardUsedOfLimit}
          value={formatCurrencyShort(status.used)}
          sub={status.usedPct === null ? d.cardNoLimit : d.cardUsedPct
            .replace('{pct}', String(Math.round(status.usedPct))).replace('{limit}', formatCurrencyShort(card.creditLimit ?? 0))}
        />
        {status.left !== null && (over
          ? <Figure label={d.cardOver} value={formatCurrencyShort(status.used - (card.creditLimit ?? 0))} />
          : <Figure label={d.cardLeft} value={formatCurrencyShort(status.left)} />)}
        <Figure {...next} />
      </div>
      {bills.length > 0 && (
        <div className="mt-3.5">
          <div className="mb-1.5 text-[11px]" style={{ color: 'var(--text-3)' }}>{d.cardBills}</div>
          <ul>
            {bills.map((b) => (
              <li key={b.close} className="flex justify-between gap-3 py-[7px] border-t border-[var(--border)] text-[12px]">
                <span className="w-[90px] shrink-0" style={{ color: 'var(--text-1)' }}>{byMonth ? capitalize(show(b.close, 'LLLL')) : date(b.close)}</span>
                <span className="flex-1" style={{ color: b.state === 'late' ? 'var(--negative)' : 'var(--text-2)' }}>{stateText(b)}</span>
                <span className="font-mono" style={{ color: 'var(--text-2)' }}>{formatCurrencyShort(b.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
