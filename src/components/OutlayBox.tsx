import { useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { useFinance, type DailyTransaction } from '../context/FinanceContext';
import {
  claimHandRefunds, linkableAmount, linkPayslipLine, markOutlaysRefunded, openOutlays, outlayLinkCandidates, outlayOwnShare, outlayRefunded,
  outlayRefundMonth, outlayRemainder, outlayTotal, payslipPayDate, refundedOutlays, refundParts, settleOutlays, suggestedPartialRefund, undoLatestRefund,
  unlinkedPayslipLines,
} from '../lib/outlays';
import type { PayslipReimbursement } from '../lib/payslip/types';
import { addMonthsKey, currentMonthKey, lastPayday, nextPayday, shortDayLabel } from '../lib/date';
import { parsePositiveNumber } from '../lib/validators';
import { txDisplayName } from '../lib/labelRules';
import { dateFnsLocale } from '../i18n/locale';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { Button } from './ui/Button';
import { ModalShell } from './ui/ModalShell';
import EditModal from './EditModal';
import { OutlayLinkPicker } from './OutlayLinkPicker';

type Undo = { message: string; onUndo: () => void };

// How long a settled rest stays in the box, so a late refund can still be marked.
const SETTLED_MONTHS = 4;

// Outlays paid for the employer that wait for their refund (src/lib/outlays.ts),
// from every month, whatever month the page shows. Tick rows and mark them
// refunded (none ticked = all). A refund counts in the month of the last payday,
// since it came with that salary. One row can be refunded in part: the rest stays
// open, or is settled when the employer refuses it, and then counts as ordinary
// spending; it stays in the list for SETTLED_MONTHS from the month it was settled
// in, so the user can open it again. Shown while anything is open or was refunded
// this month or last month (so the undo stays at hand), or while a payslip of
// this month or last month has a reimbursement line no row is linked to: the
// user links it to the purchases it pays back (OutlayLinkPicker).
export function OutlayBox({ setUndo }: { setUndo: (undo: Undo | null) => void }) {
  const {
    t, lang, dailyTransactions, setDailyTransactions, labelRules, payday, formatCurrency, payslips, internalTransferIds,
  } = useFinance();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [linking, setLinking] = useState<{ month: string; line: PayslipReimbursement } | null>(null);
  const [partial, setPartial] = useState<{ tx: DailyTransaction; error?: string } | null>(null);
  const txRef = useRef(dailyTransactions);
  useEffect(() => { txRef.current = dailyTransactions; });

  const open = useMemo(() => openOutlays(dailyTransactions), [dailyTransactions]);
  const nowKey = currentMonthKey();
  const recent = useMemo(
    () => refundedOutlays(
      dailyTransactions, [nowKey, addMonthsKey(nowKey, -1)],
      Array.from({ length: SETTLED_MONTHS }, (_, i) => addMonthsKey(nowKey, -i)),
    ),
    [dailyTransactions, nowKey],
  );
  const unlinked = useMemo(
    () => [nowKey, addMonthsKey(nowKey, -1)]
      .map((month) => ({ month, lines: unlinkedPayslipLines(dailyTransactions, payslips[month]?.reimbursements ?? [], month) }))
      .filter((m) => m.lines.length > 0),
    [dailyTransactions, payslips, nowKey],
  );
  if (open.length === 0 && recent.length === 0 && unlinked.length === 0) return null;

  const today = new Date();
  const locale = dateFnsLocale(lang);
  const due = nextPayday(payday, today);
  const dueLine = due
    ? t.budgetPage.outlayBoxDue.replace('{date}', format(due, 'd. MMMM', { locale }))
    : t.budgetPage.outlayBoxDueNoPayday;
  const paid = lastPayday(payday, today);

  const tickedOpen = open.filter((tx) => ticked.has(tx.id));
  const toggle = (id: string) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Save a change of the rows `ids`, with an undo that puts them back as they were.
  const save = (next: DailyTransaction[], ids: string[], message: string) => {
    const before = new Map(txRef.current.filter((tx) => ids.includes(tx.id)).map((tx) => [tx.id, tx]));
    setDailyTransactions(next);
    setTicked(new Set());
    setUndo({
      message,
      onUndo: () => { setDailyTransactions(txRef.current.map((tx) => before.get(tx.id) ?? tx)); setUndo(null); },
    });
  };
  const refundMonth = outlayRefundMonth(payday, today);
  // The rows marked refunded; a refund that is one of the payslip's lines gets its claim number.
  const refund = (ids: string[], amount?: number) => claimHandRefunds(
    markOutlaysRefunded(txRef.current, ids, refundMonth, 'manual', undefined, amount),
    payslips[refundMonth]?.reimbursements ?? [], refundMonth,
  ).txs;
  const markRefunded = () => {
    const ids = (tickedOpen.length ? tickedOpen : open).map((tx) => tx.id);
    save(refund(ids), ids, t.budgetPage.outlayMarked);
  };
  // The row a part refund is for: the one ticked, or the only open one.
  const single = tickedOpen.length === 1 ? tickedOpen[0] : open.length === 1 ? open[0] : null;
  const toSettle = tickedOpen.length ? tickedOpen : single ? [single] : [];
  const settle = () => {
    const ids = toSettle.map((tx) => tx.id);
    save(settleOutlays(txRef.current, ids, nowKey), ids, t.budgetPage.outlaySettled);
  };
  const savePartial = (tx: DailyTransaction, vals: Record<string, string>) => {
    const amount = parsePositiveNumber(vals.amount, lang);
    if (amount === null || amount < 0.01) { setPartial({ tx, error: t.budgetPage.outlayPartialTooSmall }); return; }
    if (amount > outlayRemainder(tx)) { setPartial({ tx, error: t.budgetPage.outlayPartialTooMuch }); return; }
    const marked = refund([tx.id], amount);
    save(vals.settle === 'true' ? settleOutlays(marked, [tx.id], nowKey) : marked, [tx.id], t.budgetPage.outlayMarked);
    setPartial(null);
  };

  // The amount typed is on this row for the same salary already: ask before it counts twice.
  const sameAmountHint = (tx: DailyTransaction, vals: Record<string, string>) => {
    const amount = parsePositiveNumber(vals.amount, lang);
    const same = refundParts(tx).find((p) => p.month === refundMonth && p.amount === amount);
    return same ? t.budgetPage.outlayPartialSame.replace('{amount}', formatCurrency(same.amount)) : '';
  };

  const undoOne = (id: string) => { setDailyTransactions(undoLatestRefund(txRef.current, id)); setUndo(null); };
  const day = (date: string) => shortDayLabel(date, today.getFullYear());

  const link = (month: string, line: PayslipReimbursement, ids: string[]) => {
    save(linkPayslipLine(txRef.current, ids, month, line.ref, line.amount), ids, t.budgetPage.outlayLinkedToast);
    setLinking(null);
  };
  const until = format(today, 'yyyy-MM-dd');
  const suggestion = (month: string, line: PayslipReimbursement) =>
    suggestedPartialRefund(dailyTransactions, line, payslipPayDate(payslips[month], month, payday), month);
  // How much of a row came back, when that is not all of it.
  const refundedOf = (tx: DailyTransaction) => t.budgetPage.outlayRefundedOf
    .replace('{amount}', formatCurrency(outlayRefunded(tx))).replace('{total}', formatCurrency(tx.amount));
  const monthName = (month: string) => format(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1), 'LLLL', { locale });

  return (
    <Card padding="sm" className="flex flex-col" style={{ background: 'var(--bg-3)' }}>
      <div className="flex items-baseline gap-3">
        <SectionLabel>{t.budgetPage.outlayBoxTitle}</SectionLabel>
        <span className="ml-auto font-mono tabular-nums text-[20px] font-medium shrink-0" style={{ color: 'var(--brass)' }}>
          {formatCurrency(outlayTotal(open))}
        </span>
      </div>
      {open.length > 0 && (
        <>
          <p className="text-[12.5px] mt-1 mb-2.5" style={{ color: 'var(--text-2)' }}>{dueLine}</p>
          <ul className="flex flex-col">
            {open.map((tx) => (
              <li key={tx.id} className="border-t border-[var(--rule)]">
                <label className="flex items-center gap-2.5 py-1.5 text-[13px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ticked.has(tx.id)}
                    onChange={() => toggle(tx.id)}
                    className="w-4 h-4 shrink-0 accent-[var(--forest)]"
                  />
                  <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-3)' }}>{day(tx.date)}</span>
                  <span className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
                    <span className="truncate" style={{ color: 'var(--text-1)' }}>{txDisplayName(tx, labelRules)}</span>
                    {outlayRefunded(tx) > 0 && (
                      <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{refundedOf(tx)}</span>
                    )}
                  </span>
                  <span className="ml-auto font-mono tabular-nums shrink-0" style={{ color: 'var(--text-1)' }}>{formatCurrency(outlayRemainder(tx))}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button size="sm" onClick={markRefunded}>
              {tickedOpen.length
                ? t.budgetPage.outlayMarkCount.replace('{n}', String(tickedOpen.length))
                : t.budgetPage.outlayMarkAll}
            </Button>
            <Button size="sm" disabled={!single} onClick={() => single && setPartial({ tx: single })}>{t.budgetPage.outlayPartial}</Button>
            <Button size="sm" disabled={!toSettle.length} title={t.budgetPage.outlaySettleTitle} onClick={settle}>{t.budgetPage.outlaySettle}</Button>
            {paid && (
              <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                {t.budgetPage.outlayRefundedWith.replace('{date}', format(paid, 'd. MMMM', { locale }))}
              </span>
            )}
          </div>
        </>
      )}
      {unlinked.map(({ month, lines }) => (
        <div key={month} className={`${open.length ? 'mt-3 pt-2.5 border-t border-[var(--rule)]' : 'mt-2'}`}>
          <div className="text-[11px] mb-1" style={{ color: 'var(--warning)' }}>
            {(lines.length === 1 ? t.budgetPage.outlayUnlinkedOne : t.budgetPage.outlayUnlinkedMany.replace('{n}', String(lines.length)))
              .replace('{month}', monthName(month))}
          </div>
          <ul className="flex flex-col">
            {lines.map((line) => (
              <li key={line.ref} className="flex items-center gap-2.5 py-1 text-[12.5px]">
                <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-3)' }}>{line.ref}</span>
                <span className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
                  <span style={{ color: 'var(--text-1)' }}>{t.budgetPage.outlayLinkLine}</span>
                  {suggestion(month, line) && (
                    <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {t.budgetPage.outlayLinkSuggested.replace('{name}', txDisplayName(suggestion(month, line)!, labelRules))}
                    </span>
                  )}
                </span>
                <span className="ml-auto font-mono tabular-nums shrink-0" style={{ color: 'var(--text-1)' }}>{formatCurrency(line.amount)}</span>
                <Button size="sm" onClick={() => setLinking({ month, line })}>{t.budgetPage.outlayLinkAction}</Button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {linking && (
        <ModalShell
          title={t.budgetPage.outlayLinkTitle.replace('{ref}', linking.line.ref)}
          onClose={() => setLinking(null)}
          closeLabel={t.cancel}
          panelClassName="sm:min-w-[420px] sm:max-w-md space-y-3"
        >
          <div className="flex items-center gap-2.5 text-[12.5px]">
            <span style={{ color: 'var(--text-2)' }}>{t.budgetPage.outlayLinkLine}</span>
            <span className="ml-auto font-mono tabular-nums" style={{ color: 'var(--text-1)' }}>{formatCurrency(linking.line.amount)}</span>
          </div>
          <OutlayLinkPicker
            line={linking.line}
            candidates={outlayLinkCandidates(dailyTransactions, {
              month: linking.month, ref: linking.line.ref, amount: linking.line.amount, until, transferIds: internalTransferIds,
            })}
            amountOf={(tx) => linkableAmount(tx, linking.month, linking.line.ref, linking.line.amount)}
            initial={[]}
            suggested={suggestion(linking.month, linking.line)?.id}
            onConfirm={(ids) => link(linking.month, linking.line, ids)}
          />
        </ModalShell>
      )}
      {partial && (
        <EditModal
          title={t.budgetPage.outlayPartialTitle.replace('{name}', txDisplayName(partial.tx, labelRules))}
          header={(
            <p className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>
              {t.budgetPage.outlayPartialOpen.replace('{amount}', formatCurrency(outlayRemainder(partial.tx)))}
            </p>
          )}
          fields={[
            { key: 'amount', label: t.budgetPage.outlayPartialAmount, type: 'number', value: '', placeholder: '0', hintFor: (vals) => sameAmountHint(partial.tx, vals) },
            { key: 'settle', label: t.budgetPage.outlayPartialSettle, type: 'checkbox', value: 'false', hint: t.budgetPage.outlayPartialSettleHint },
          ]}
          error={partial.error}
          onSave={(vals) => savePartial(partial.tx, vals)}
          onCancel={() => setPartial(null)}
        />
      )}
      {recent.length > 0 && (
        <div className={`${open.length || unlinked.length ? 'mt-3 pt-2.5 border-t border-[var(--rule)]' : 'mt-2'}`}>
          <div className="text-[11px] mb-1" style={{ color: 'var(--text-3)' }}>{t.budgetPage.outlayRecentlyRefunded}</div>
          <ul className="flex flex-col gap-1">
            {recent.map((tx) => {
              const own = outlayOwnShare(tx);
              const undoLabel = own > 0 ? t.budgetPage.outlayUndoSettle : t.budgetPage.outlayUndoRefund;
              return (
              <li key={tx.id} className="flex items-center gap-2.5 text-[12px]" style={{ color: 'var(--text-2)' }}>
                <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-3)' }}>{day(tx.date)}</span>
                <span className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
                  <span className="truncate">{txDisplayName(tx, labelRules)}</span>
                  {own > 0 && (
                    <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {t.budgetPage.outlayOwnShare.replace('{amount}', formatCurrency(own))}
                    </span>
                  )}
                </span>
                <span className="ml-auto font-mono tabular-nums shrink-0">{formatCurrency(outlayRefunded(tx))}</span>
                <button
                  type="button"
                  onClick={() => undoOne(tx.id)}
                  aria-label={`${undoLabel} — ${txDisplayName(tx, labelRules)}`}
                  className="shrink-0 underline-offset-2 hover:underline"
                  style={{ color: 'var(--text-2)' }}
                >
                  {undoLabel}
                </button>
              </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}
