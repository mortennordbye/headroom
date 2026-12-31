import { useState, type ReactNode } from 'react';
import { useFinance } from '../context/FinanceContext';
import { ModalShell } from './ui/ModalShell';
import { NumberRow } from './ui/NumberRow';
import { SegmentedControl } from './ui/SegmentedControl';
import { addMonthsKey, currentMonthKey } from '../lib/date';
import { proposeHistoryFill, type FillDebt, type HistoryRun } from '../lib/historyGaps';
import { useMonthNames } from '../hooks/useMonthNames';

/**
 * Fills in many past months at once: the debts of the months recorded without
 * them, and what must come out of the months with only a total. The figures are
 * worked out from the recorded month after the range (src/lib/historyGaps.ts);
 * nothing is stored before the user saves, and it is stored as an estimate.
 */
export default function HistoryFillModal({ run, onClose }: { run: HistoryRun; onClose: () => void }) {
  const { t, formatCurrency, historyStores, fillHistory } = useFinance();
  const c = t.historyFill;
  const { monthLabel, rangeLabel } = useMonthNames();
  const start = run.open.length ? run.open : run.months;
  const [range, setRange] = useState({ from: start[0], to: start[start.length - 1] });
  const [edits, setEdits] = useState<Record<string, FillDebt>>({});
  const [totalHasDebt, setTotalHasDebt] = useState<boolean>();
  const [totalIsMine, setTotalIsMine] = useState<boolean>();
  const [coOwnerPart, setCoOwnerPart] = useState<number>();

  const fill = { ...range, debts: Object.values(edits), totalHasDebt, totalIsMine, coOwnerPart };
  const proposal = proposeHistoryFill(historyStores, fill, currentMonthKey());
  const { months, debts, asks } = proposal;
  const inRange = months.map(m => m.month);
  const totals = months.filter(m => m.deductions);
  const answered = (!asks.includes('totalHasDebt') || totalHasDebt !== undefined)
    && (!asks.includes('totalIsMine') || totalIsMine === true || (totalIsMine === false && proposal.coOwnerPart !== null));
  // The debts matter unless every month is a total that has them in it already.
  const showDebts = debts.length > 0 && (totals.length < months.length || totalHasDebt === false);

  // A typed balance belongs to the first month of the range, so a new range starts over.
  const pickRange = (next: { from: string; to: string }) => { setRange(next); setEdits({}); setCoOwnerPart(undefined); };
  const edit = (id: string, patch: Partial<FillDebt>) => setEdits(prev => ({ ...prev, [id]: { ...prev[id], id, ...patch } }));
  const totalLabel = rangeLabel(totals.map(m => m.month));

  const save = () => { fillHistory(fill); onClose(); };

  return (
    <ModalShell
      title={c.title}
      onClose={onClose}
      closeLabel={t.historyManager.cancel}
      preventBackdropClose
      panelClassName="sm:min-w-[520px] sm:max-w-xl space-y-4 max-h-[85vh] flex flex-col"
      footer={
        <div className="shrink-0 pt-2 space-y-2">
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{answered ? c.estimateNote : c.answerFirst}</p>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="flex-1 py-2.5 rounded-[8px] text-[13px] font-semibold border"
              style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}
            >
              {t.historyManager.cancel}
            </button>
            <button
              onClick={save}
              disabled={!answered}
              className="flex-1 py-2.5 rounded-[8px] text-[13px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {c.save}
            </button>
          </div>
        </div>
      }
    >
      <div className="overflow-y-auto -mx-1 px-1 space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <MonthSelect label={c.from} value={range.from} months={run.months.filter(m => m <= range.to)} onChange={from => pickRange({ ...range, from })} />
          <MonthSelect label={c.to} value={range.to} months={run.months.filter(m => m >= range.from)} onChange={to => pickRange({ ...range, to })} />
        </div>

        {asks.includes('totalHasDebt') && (
          <Question text={c.askDebt.replace('{months}', totalLabel)}>
            <SegmentedControl
              ariaLabel={c.askDebt.replace('{months}', totalLabel)}
              items={[{ value: 'yes', label: c.yes }, { value: 'no', label: c.no }]}
              value={totalHasDebt === undefined ? undefined : totalHasDebt ? 'yes' : 'no'}
              onChange={v => setTotalHasDebt(v === 'yes')}
            />
          </Question>
        )}

        {asks.includes('totalIsMine') && (
          <Question text={c.askShare.replace('{months}', totalLabel)}>
            <SegmentedControl
              ariaLabel={c.askShare.replace('{months}', totalLabel)}
              items={[{ value: 'mine', label: c.mine }, { value: 'whole', label: c.whole }]}
              value={totalIsMine === undefined ? undefined : totalIsMine ? 'mine' : 'whole'}
              onChange={v => setTotalIsMine(v === 'mine')}
            />
            {totalIsMine === false && (
              <div className="mt-3 space-y-2">
                <NumberRow
                  label={c.coOwnerPart.replace('{month}', monthLabel(totals[0].month))}
                  value={proposal.coOwnerPart}
                  onCommit={setCoOwnerPart}
                />
                <Hint>{proposal.coOwnerPart === null ? c.coOwnerPartUnknown : c.coOwnerPartHint}</Hint>
              </div>
            )}
          </Question>
        )}

        {showDebts && (
          <section className="space-y-3">
            <h4 className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>{c.debts}</h4>
            <Hint>{c.debtsHint.replace('{month}', monthLabel(run.anchor))}</Hint>
            {debts.map((d) => {
              const exists = d.from <= range.to;
              return (
                <div key={d.id} className="rounded-[8px] border p-3 space-y-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>{d.name}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <MonthSelect
                      label={c.existedFrom}
                      value={exists ? d.from : ''}
                      months={inRange}
                      none={c.notInRange}
                      onChange={from => edit(d.id, { from: from || addMonthsKey(range.to, 1), balance: undefined })}
                    />
                    {exists && (
                      <NumberRow
                        label={c.balanceIn.replace('{month}', monthLabel(d.from))}
                        value={d.balance}
                        onCommit={v => edit(d.id, { balance: Math.max(0, v) })}
                      />
                    )}
                  </div>
                  {exists && d.level && <Hint>{c.level}</Hint>}
                </div>
              );
            })}
          </section>
        )}

        {proposal.serial && <Hint>{c.serialHint}</Hint>}

        <table className="w-full text-[12px] tabular-nums">
          <caption className="text-left text-[13px] font-semibold pb-2" style={{ color: 'var(--text-1)' }}>{c.preview}</caption>
          <thead>
            <tr style={{ color: 'var(--text-3)' }}>
              <th scope="col" className="text-left font-medium py-1.5">{t.yearReview.month}</th>
              <th scope="col" className="text-right font-medium py-1.5">{c.now}</th>
              <th scope="col" className="text-right font-medium py-1.5">{c.after}</th>
            </tr>
          </thead>
          <tbody>
            {months.map(m => (
              <tr key={m.month} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-1.5 capitalize" style={{ color: 'var(--text-2)' }}>{monthLabel(m.month)}</td>
                <td className="py-1.5 text-right font-mono" style={{ color: 'var(--text-3)' }}>{formatCurrency(m.before)}</td>
                <td className="py-1.5 text-right font-mono" style={{ color: 'var(--text-1)' }}>
                  {m.deductions && !answered ? '—' : formatCurrency(m.after)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ModalShell>
  );
}

const Hint = ({ children }: { children: string }) => (
  <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{children}</p>
);

const Question = ({ text, children }: { text: string; children: ReactNode }) => (
  <section>
    <p className="text-[13px] leading-relaxed mb-2" style={{ color: 'var(--text-1)' }}>{text}</p>
    {children}
  </section>
);

function MonthSelect({ label, value, months, none, onChange }: {
  label: string; value: string; months: string[]; none?: string; onChange: (month: string) => void;
}) {
  const { monthLabel } = useMonthNames();
  return (
    <label className="block">
      <span className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-3)' }}>{label}</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-full h-10 px-3 rounded-[8px] text-[14px] outline-none border"
        style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
      >
        {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
        {none && <option value="">{none}</option>}
      </select>
    </label>
  );
}
