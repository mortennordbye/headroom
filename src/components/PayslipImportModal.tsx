import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactDOM from 'react-dom';
import { Check, FileText, Loader2, Maximize2, Upload, X } from 'lucide-react';
import { format, parse } from 'date-fns';
import { useFinance, type BonusType, type DailyTransaction } from '../context/FinanceContext';
import { dateFnsLocale, intlLocale } from '../i18n/locale';
import { BONUS_TYPE_ORDER, bonusTypeLabels } from './bonusTypeLabels';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { ModalShell } from './ui/ModalShell';
import {
  parsePayslip, parsePayslipAmount, payslipBonusDrafts, payslipOvertimeDrafts, overtimeEntryOf, PROVIDERS,
  type ParsedPayslip, type PayslipBonus, type PayslipCorrection, type PayslipOvertime, type PayslipOvertimeDraft, type PayslipReimbursement,
} from '../lib/payslip';
import {
  applyPayslipRefunds, claimHandRefunds, linkableAmount, linkPayslipLine, outlayLinkCandidates, refundParts, suggestedPartialRefund, type PayslipRefundResult,
} from '../lib/outlays';
import { txDisplayName } from '../lib/labelRules';
import { OutlayLinkPicker } from './OutlayLinkPicker';

/** One editable payslip row. Figure fields are strings so any misparse can be
 * corrected before importing. In single-payslip mode all fields show; in batch
 * mode only net is editable inline (the rest are stored from the parse). */
interface Row {
  pageIndex: number;
  employer: string;
  month: string;
  net: string;
  gross: string;
  tax: string;
  base: string;
  holidayPay: string;
  include: boolean;
  /** Reimbursement lines read from the slip; null when the provider has none. */
  reimbursements: PayslipReimbursement[] | null;
  payDate: string | null;
  /** Bonus lines read from the slip. */
  bonuses: PayslipBonus[];
  /** Per bonus line: the user's tick (null = the default), and the type picked (null = the guess). */
  bonusPicks: { include: boolean | null; type: BonusType | null }[];
  /** Overtime and on-call lines read from the slip. */
  overtime: PayslipOvertime[];
  /** Per overtime line: the user's tick (null = the default), and the figures typed for an uncertain line. */
  overtimePicks: { include: boolean | null; hours: string; amount: string }[];
  /** Negative bonus and overtime lines that no other line cancels. */
  corrections: PayslipCorrection[];
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'parsing' }
  | { kind: 'error'; message: string }
  | { kind: 'review' };

const toInput = (n: number | null | undefined): string => (n == null ? '' : String(n).replace('.', ','));
const toNumber = (s: string): number => (s.trim() === '' ? NaN : parsePayslipAmount(s));
const numOr0 = (s: string): number => { const n = toNumber(s); return Number.isNaN(n) ? 0 : n; };

/** Dedupe payslips that share a month, keeping the one with the highest net
 * (an archive can contain a real run and a 0,00 void run for the same month). */
function dedupeByMonth(items: { parsed: ParsedPayslip; pageIndex: number }[]) {
  const byMonth = new Map<string, { parsed: ParsedPayslip; pageIndex: number }>();
  const noMonth: { parsed: ParsedPayslip; pageIndex: number }[] = [];
  for (const it of items) {
    const key = it.parsed.period;
    if (!key) { noMonth.push(it); continue; }
    const cur = byMonth.get(key);
    if (!cur || (it.parsed.net ?? -Infinity) > (cur.parsed.net ?? -Infinity)) byMonth.set(key, it);
  }
  return [...byMonth.values(), ...noMonth];
}

/**
 * Import payslips into the budget — a single month or a whole archive.
 * The PDF is parsed entirely in the browser (see extractPayslipPages); its bytes
 * are never uploaded, persisted, or added to app state. Parsed figures pre-fill
 * editable rows the user can correct, a rendered page lets them validate against
 * the document, and on confirm each month's figures are stored via `setPayslip`
 * with that month's budget income set to the net pay via `setMonthlyIncomeForMonth`.
 */
export default function PayslipImportModal({ onClose }: { onClose: () => void }) {
  const {
    t, payslips, setPayslip, setMonthlyIncomeForMonth, dailyTransactions, setDailyTransactions, labelRules, formatCurrency,
    internalTransferIds, jobs, bonuses, overtime, addPayslipPay, payday, lang,
  } = useFinance();
  const im = t.salary.importPayslip;

  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [providerId, setProviderId] = useState<string>(PROVIDERS[0].id);
  // Badge text comes from the provider registry, never a hardcoded vendor name.
  const providerName = PROVIDERS.find(p => p.id === providerId)?.name ?? providerId;
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [singleThumb, setSingleThumb] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ pageIndex: number; url: string | null } | null>(null);
  // Links the user makes here, per month and claim number: the rows a line
  // pays back. Saved with the import (Avbryt drops them). An empty list
  // removes a link made earlier.
  const [handLinks, setHandLinks] = useState<Record<string, Record<string, string[]>>>({});
  const [linking, setLinking] = useState<{ month: string; ref: string } | null>(null);
  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The shell's trap stays active; the lightbox (own portal, sibling tree) has
  // its own trap that holds focus, so Escape there closes the preview first
  // (not the whole modal).
  const lightboxRef = useFocusTrap<HTMLDivElement>(() => setPreview(null), undefined, preview !== null);

  const single = rows.length === 1;

  const handleFile = async (f: File) => {
    setFile(f);
    setSingleThumb(null);
    setPhase({ kind: 'parsing' });
    try {
      const { extractPayslipPages, renderPdfPage } = await import('../lib/payslip/extractPdfText');
      const pages = await extractPayslipPages(f);
      const parsed = pages
        .map((lines, pageIndex) => ({ parsed: parsePayslip(lines, providerId), pageIndex }))
        .filter((x): x is { parsed: ParsedPayslip; pageIndex: number } => x.parsed !== null);
      if (parsed.length === 0) {
        setPhase({ kind: 'error', message: im.parseError });
        return;
      }
      const newRows: Row[] = dedupeByMonth(parsed)
        .map(({ parsed: p, pageIndex }) => ({
          pageIndex,
          employer: p.employer,
          month: p.period ?? '',
          net: toInput(p.net),
          gross: toInput(p.gross),
          tax: toInput(p.taxWithheld),
          base: toInput(p.monthlySalary),
          holidayPay: toInput(p.holidayPayThisYear),
          include: true,
          reimbursements: p.reimbursements,
          payDate: p.payDate,
          bonuses: p.bonuses,
          bonusPicks: p.bonuses.map(() => ({ include: null, type: null })),
          overtime: p.overtime,
          overtimePicks: p.overtime.map(o => ({ include: null, hours: '', amount: toInput(o.amount) })),
          corrections: p.corrections,
        }))
        .sort((a, b) => b.month.localeCompare(a.month));
      setRows(newRows);
      setPhase({ kind: 'review' });
      // Eagerly render the thumbnail only for a single payslip (cheap).
      if (newRows.length === 1) {
        void renderPdfPage(f, newRows[0].pageIndex).then(setSingleThumb);
      }
    } catch {
      setPhase({ kind: 'error', message: im.readError });
    }
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) void handleFile(f);
  };

  const updateRow = (i: number, patch: Partial<Row>) =>
    setRows(rs => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const openPreview = async (pageIndex: number) => {
    if (!file) return;
    setPreview({ pageIndex, url: null });
    const { renderPdfPage } = await import('../lib/payslip/extractPdfText');
    const url = await renderPdfPage(file, pageIndex);
    setPreview(p => (p && p.pageIndex === pageIndex ? { pageIndex, url } : p));
  };

  const validRows = useMemo(
    () => rows.filter(r => r.include && r.month.length > 0 && !Number.isNaN(toNumber(r.net))),
    [rows],
  );

  // Each month's reimbursement lines matched to open outlays, oldest month
  // first, so a row paid back by one payslip is not offered to the next. The
  // user's links for a month go in first, so those lines are not matched
  // again. The ledger after every match is what the import saves. Keyed on
  // the months, pay dates and lines only, so typing a figure does not rerun
  // the search.
  const refundKey = JSON.stringify(validRows
    .filter(r => r.reimbursements)
    .map(r => [r.month, r.payDate ?? `${r.month}-31`, r.reimbursements] as const)
    .sort((a, b) => a[0].localeCompare(b[0])));
  type MonthRefunds = PayslipRefundResult & {
    reopened: number; lines: PayslipReimbursement[]; payDate: string; linked: Map<string, string[]>;
  };
  const refunds = useMemo(() => {
    let txs = dailyTransactions;
    const byMonth = new Map<string, MonthRefunds>();
    const months = JSON.parse(refundKey) as [string, string, PayslipReimbursement[]][];
    for (const [month, payDate, lines] of months) {
      // Refunds typed in before the import are lines too, so the user can change them here.
      txs = claimHandRefunds(txs, lines, month).txs;
      for (const [ref, ids] of Object.entries(handLinks[month] ?? {})) {
        txs = linkPayslipLine(txs, ids, month, ref, lines.find((l) => l.ref === ref)?.amount);
      }
      const applied = applyPayslipRefunds(txs, lines, month, payDate);
      txs = applied.txs;
      byMonth.set(month, { ...applied.result, reopened: applied.reopened.length, lines, payDate, linked: new Map() });
    }
    // The lines linked by hand (here or earlier) and their rows.
    for (const tx of txs) {
      for (const { month, source, ref } of refundParts(tx)) {
        const res = source === 'manual' && ref ? byMonth.get(month) : undefined;
        if (!res || !ref || !res.lines.some((l) => l.ref === ref)) continue;
        res.linked.set(ref, [...(res.linked.get(ref) ?? []), tx.id]);
      }
    }
    return { txs, byMonth };
  }, [dailyTransactions, refundKey, handLinks]);

  // Each row's bonus lines as bonuses to save, from its current month (the
  // user can correct the month) and the bonuses already stored.
  // A correction that no line cancels can belong to any of them, so then none is
  // ticked from the start.
  const corrected = (r: Row, of: PayslipCorrection['of']) => r.corrections.some(c => c.of === of);
  const bonusDrafts = (r: Row) => payslipBonusDrafts(r, jobs, bonuses, payday)
    .map((d, i) => ({ ...d, checked: !d.registered && (r.bonusPicks[i].include ?? !corrected(r, 'bonus')) }));

  // The same for its overtime and on-call lines, compared with what is stored as
  // the slip has them. A line the parser was not sure of then takes the figures
  // the user typed. `entry` is null until they are valid.
  const overtimeDrafts = (r: Row) => {
    const typed = (s: string) => { const n = toNumber(s); return n > 0 ? n : null; };
    return payslipOvertimeDrafts(r, jobs, overtime, payday).map((slip, i) => {
      const pick = r.overtimePicks[i];
      const uncertain = slip.hours == null;
      const d = uncertain ? { ...slip, hours: typed(pick.hours), amount: typed(pick.amount) ?? NaN } : slip;
      const entry = overtimeEntryOf(d, overtimeNote(d));
      const byDefault = !d.covered && d.hours != null && !corrected(r, 'overtime');
      return { ...d, slipLine: slip, uncertain, entry, checked: !d.registered && !!entry && (pick.include ?? byDefault) };
    });
  };
  const hoursText = (n: number) => n.toLocaleString(intlLocale(lang), { maximumFractionDigits: 2 });
  const overtimeNote = (d: PayslipOvertimeDraft) =>
    (d.kind === 'onCall' && d.hours != null ? im.onCallNote.replace('{text}', d.text).replace('{n}', hoursText(d.hours)) : d.text);

  const doImport = () => {
    if (refunds.txs !== dailyTransactions) setDailyTransactions(refunds.txs);
    const pay: Parameters<typeof addPayslipPay>[0] = { bonuses: [], overtime: [] };
    for (const r of validRows) {
      bonusDrafts(r).forEach((d, i) => {
        const pick = r.bonusPicks[i];
        if (!d.checked) return;
        // includeInBudget off: the net pay set below already holds the bonus.
        pay.bonuses.push({ date: d.date, amount: d.amount, type: pick?.type ?? d.type, jobId: d.jobId ?? undefined, includeInBudget: false });
      });
      // includeInBudget is off on these too, for the same reason.
      for (const d of overtimeDrafts(r)) if (d.checked && d.entry) pay.overtime.push(d.entry);
      const net = toNumber(r.net);
      const holiday = toNumber(r.holidayPay);
      setPayslip(r.month, {
        gross: numOr0(r.gross),
        net,
        tax: numOr0(r.tax),
        base: numOr0(r.base),
        holidayPay: Number.isNaN(holiday) ? undefined : holiday,
        ...(r.reimbursements ? { reimbursements: r.reimbursements } : {}),
        ...(r.payDate ? { payDate: r.payDate } : {}),
      });
      // Net pay is the real take-home — overwrite the month's budget income.
      setMonthlyIncomeForMonth(r.month, net);
    }
    addPayslipPay(pay);
    onClose();
  };

  const figureInput = (i: number, key: keyof Row, label: string) => (
    <label className="block">
      <span className="text-[11px] font-medium text-[var(--text-2)]">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={rows[i][key] as string}
        onChange={e => updateRow(i, { [key]: e.target.value })}
        className="mt-1 w-full h-9 px-2 rounded-[6px] text-[13px] font-mono tabular-nums bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)]"
      />
    </label>
  );

  // One line the user links by hand: its claim number and amount, how many
  // rows it is linked to, and the picker when it is open.
  const linkRow = (month: string, res: MonthRefunds, line: PayslipReimbursement) => {
    const ids = res.linked.get(line.ref) ?? [];
    const open = linking?.month === month && linking.ref === line.ref;
    const b = t.budgetPage;
    const byId = new Map(dailyTransactions.map((tx) => [tx.id, tx]));
    const linkable = new Map(refunds.txs.map((tx) => [tx.id, tx]));
    const suggested = ids.length ? null : suggestedPartialRefund(refunds.txs, line, res.payDate, month, res.lines);
    return (
      <div key={line.ref}>
        <div className="flex flex-wrap items-center gap-x-2.5 py-1.5 border-t border-[var(--border)] text-[12.5px]">
          <span className="font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--text-3)' }}>{line.ref}</span>
          <span style={{ color: 'var(--text-1)' }}>{b.outlayLinkLine}</span>
          {suggested && !open && (
            <span className="order-last w-full text-[11px]" style={{ color: 'var(--text-3)' }}>{b.outlayLinkSuggested.replace('{name}', txDisplayName(suggested, labelRules))}</span>
          )}
          {ids.length > 0 && !open && (
            <span style={{ color: 'var(--positive)' }}>{b.outlayLinkLinked.replace('{n}', String(ids.length))}</span>
          )}
          <span className="ml-auto font-mono tabular-nums" style={{ color: 'var(--text-1)' }}>{formatCurrency(line.amount)}</span>
          <button
            type="button"
            onClick={() => setLinking(open ? null : { month, ref: line.ref })}
            aria-expanded={open}
            className="px-2.5 py-1 rounded-[6px] text-[12px] font-medium border bg-[var(--bg-elev)] text-[var(--text-1)]"
            style={{ borderColor: open ? 'var(--accent)' : 'var(--border)' }}
          >
            {open ? b.outlayLinkClose : ids.length ? b.outlayLinkEdit : b.outlayLinkAction}
          </button>
        </div>
        {open && (
          <div className="mb-2">
            <OutlayLinkPicker
              key={`${month}|${line.ref}`}
              line={line}
              // The rows as the ledger has them now, so a row linked here
              // still shows in the group it came from.
              candidates={outlayLinkCandidates(refunds.txs, { month, ref: line.ref, amount: line.amount, until: res.payDate, transferIds: internalTransferIds })
                .map((tx) => byId.get(tx.id) ?? tx)}
              amountOf={(tx) => linkableAmount(linkable.get(tx.id) ?? tx, month, line.ref, line.amount)}
              initial={ids}
              suggested={suggested?.id}
              onConfirm={(picked) => {
                setHandLinks((prev) => ({ ...prev, [month]: { ...prev[month], [line.ref]: picked } }));
                setLinking(null);
              }}
            />
          </div>
        )}
      </div>
    );
  };

  // What the import does with a month's reimbursement lines: the outlays they
  // pay back, and the lines left for the user to link.
  const refundSummary = (month: string) => {
    const res = refunds.byMonth.get(month);
    if (!res || (res.matched.length === 0 && res.unmatched.length === 0 && res.reopened === 0 && res.linked.size === 0)) return null;
    const linkLines = res.lines.filter((l) => res.linked.has(l.ref) || res.unmatched.includes(l));
    const byId = new Map(refunds.txs.map(tx => [tx.id, tx]));
    const paidBy = (tx: DailyTransaction, ref: string) =>
      refundParts(tx).find(p => p.month === month && p.ref === ref)?.amount ?? tx.amount;
    const rows = res.matched.flatMap(m => m.ids.map(id => ({ tx: byId.get(id), ref: m.ref })))
      .filter((x): x is { tx: NonNullable<typeof x.tx>; ref: string } => !!x.tx);
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    return (
      <div className="text-[12px] space-y-0.5" style={{ color: 'var(--text-2)' }}>
        {rows.length > 0 && (
          <>
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--positive)' }}>
              <Check size={13} />
              {im.refundsMatched
                .replace('{n}', String(rows.length))
                .replace('{sum}', formatCurrency(sum(res.matched.map(m => m.amount))))}
            </div>
            <ul className="pl-5">
              {rows.map(({ tx, ref }) => (
                <li key={tx.id} className="font-mono tabular-nums text-[11.5px]">
                  {'· '}{im.refundsRow
                    .replace('{description}', txDisplayName(tx, labelRules))
                    .replace('{amount}', formatCurrency(paidBy(tx, ref)))
                    .replace('{ref}', ref)}
                </li>
              ))}
            </ul>
          </>
        )}
        {res.unmatched.length > 0 && (
          <div className="pt-1.5 font-semibold" style={{ color: 'var(--warning)' }}>
            {res.unmatched.length === 1 ? im.refundsUnmatchedOne : im.refundsUnmatched.replace('{n}', String(res.unmatched.length))}
          </div>
        )}
        {linkLines.map((line) => linkRow(month, res, line))}
        {res.reopened > 0 && (
          <div className="pl-5 text-[11.5px]" style={{ color: 'var(--warning)' }}>
            {'· '}{im.refundsReopened.replace('{n}', String(res.reopened))}
          </div>
        )}
      </div>
    );
  };

  // The slip's bonus lines: each to be saved as a bonus (tick, type) or shown
  // as already registered. Nothing when the slip has none.
  const dateLocale = dateFnsLocale(lang);
  const monthText = (month: string) => format(parse(month, 'yyyy-MM', new Date()), 'MMMM yyyy', { locale: dateLocale });
  const dayText = (date: string) => format(parse(date, 'yyyy-MM-dd', new Date()), 'dd.MM.yyyy');
  // One pay line to save: a tick, its text, the controls (or «already registered»), the amount and what happens to it.
  const payLine = (key: number, l: {
    hintId: string; text: string; registered: boolean; checked: boolean; disabled?: boolean; onCheck: (on: boolean) => void;
    controls?: ReactNode; amount: ReactNode; hint: string; hintColor?: string;
  }) => (
    <div key={key}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-1.5 border-t border-[var(--border)] text-[12.5px]" style={l.registered ? { opacity: 0.6 } : undefined}>
        <input
          type="checkbox"
          checked={l.checked}
          disabled={l.registered || l.disabled}
          onChange={e => l.onCheck(e.target.checked)}
          aria-label={l.text}
          aria-describedby={l.hintId}
          className="accent-[var(--accent)] shrink-0"
        />
        <span className="flex-1 basis-32 min-w-0 break-words" style={{ color: 'var(--text-1)' }}>{l.text}</span>
        {l.registered && <span className="shrink-0" style={{ color: 'var(--text-3)' }}>{im.bonusAlready}</span>}
        {l.controls}
        <span className="ml-auto font-mono tabular-nums shrink-0" style={{ color: 'var(--text-1)' }}>{l.amount}</span>
      </div>
      <div id={l.hintId} className="text-[11.5px]" style={{ color: l.hintColor ?? 'var(--text-3)' }}>{l.hint}</div>
    </div>
  );
  // The employer of the job a line is saved on, as the user named it.
  const employerOf = (jobId: string | null, r: Row) => jobs.find(j => j.id === jobId)?.employer.trim() || r.employer;
  const correctionNotes = (r: Row, of: PayslipCorrection['of']) => r.corrections.filter(c => c.of === of).map((c, k) => (
    <p key={k} role="status" className="text-[11.5px]" style={{ color: 'var(--warning)' }}>
      {im.correctionHint.replace('{text}', () => c.text).replace('{amount}', formatCurrency(c.amount))}
    </p>
  ));
  const bonusSection = (i: number) => {
    const r = rows[i];
    const drafts = bonusDrafts(r);
    const corrections = correctionNotes(r, 'bonus');
    if (drafts.length === 0 && corrections.length === 0) return null;
    const label = bonusTypeLabels(t.salary);
    const setPick = (j: number, patch: Partial<Row['bonusPicks'][number]>) =>
      updateRow(i, { bonusPicks: r.bonusPicks.map((p, k) => (k === j ? { ...p, ...patch } : p)) });
    return (
      <div className="text-[12px] space-y-0.5" style={{ color: 'var(--text-2)' }}>
        <div className="pt-1.5 font-semibold" style={{ color: 'var(--text-1)' }}>{drafts.some(d => d.type === 'commission') ? im.bonusCommissionTitle : im.bonusTitle}</div>
        {corrections}
        {drafts.map((d, j) => {
          const pick = r.bonusPicks[j];
          const commission = (pick.type ?? d.type) === 'commission';
          const hint = d.registered
            ? (d.storedAmount !== undefined ? (d.storedAmount === d.slipAmount ? im.commissionSumHint : im.commissionDiffersHint) : commission ? im.commissionAlreadyHint : im.bonusAlreadyHint)
              .replace('{amount}', formatCurrency(d.storedAmount ?? d.amount))
              .replace('{slip}', formatCurrency(d.slipAmount ?? d.amount))
              .replace('{month}', monthText(r.month))
            : (commission
              ? (d.jobId ? im.commissionSaveHint : im.commissionSaveHintNoJob)
              : (d.jobId ? im.bonusSaveHint : im.bonusSaveHintNoJob))
              .replace('{date}', dayText(d.date))
              .replace('{employer}', () => employerOf(d.jobId, r));
          return payLine(j, {
            hintId: `${uid}-b${i}-${j}`, text: d.text, registered: d.registered, checked: d.checked, onCheck: on => setPick(j, { include: on }),
            amount: formatCurrency(d.amount), hint,
            controls: !d.registered && (
              <select
                value={pick.type ?? d.type}
                onChange={e => setPick(j, { type: e.target.value as BonusType })}
                disabled={!d.checked}
                aria-label={im.bonusType}
                aria-describedby={`${uid}-b${i}-${j}`}
                className="h-7 px-1.5 rounded-[6px] text-[12px] bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)] disabled:opacity-40 shrink-0"
              >
                {BONUS_TYPE_ORDER.map(bt => <option key={bt} value={bt}>{label[bt]}</option>)}
              </select>
            ),
          });
        })}
      </div>
    );
  };

  // The slip's overtime and on-call lines, as the bonus lines. A line whose
  // hours do not fit its amount has fields for the user to fill in.
  const overtimeSection = (i: number) => {
    const r = rows[i];
    const drafts = overtimeDrafts(r);
    const corrections = correctionNotes(r, 'overtime');
    if (drafts.length === 0 && corrections.length === 0) return null;
    const setPick = (j: number, patch: Partial<Row['overtimePicks'][number]>) =>
      updateRow(i, { overtimePicks: r.overtimePicks.map((p, k) => (k === j ? { ...p, ...patch } : p)) });
    const field = (j: number, key: 'hours' | 'amount', label: string, width: string) => (
      <input
        type="text"
        inputMode="decimal"
        value={r.overtimePicks[j][key]}
        placeholder={label}
        aria-label={`${label}, ${r.overtime[j].text}`}
        aria-describedby={`${uid}-o${i}-${j}`}
        onChange={e => setPick(j, { [key]: e.target.value })}
        className={`${width} h-7 px-1.5 rounded-[6px] text-[12px] text-right font-mono tabular-nums bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)] shrink-0`}
      />
    );
    return (
      <div className="text-[12px] space-y-0.5" style={{ color: 'var(--text-2)' }}>
        <div className="pt-1.5 font-semibold" style={{ color: 'var(--text-1)' }}>{im.overtimeTitle}</div>
        {corrections}
        {drafts.map((d, j) => {
          // An on-call line can be saved as it is, so its warnings stand together until it is ticked.
          const unread = d.uncertain && (!d.entry || (d.kind === 'onCall' && !d.checked));
          const editable = d.uncertain && !d.registered;
          const hints = d.registered
            ? [d.storedAmount === undefined ? im.overtimeAlreadyHint : d.storedAmount === d.slipAmount ? im.overtimeSumHint : im.overtimeDiffersHint]
            : [
              ...(unread ? [d.kind === 'onCall' ? im.onCallUnreadHint : im.overtimeUnreadHint] : []),
              ...(d.covered && d.entry ? [im.onCallCoveredHint] : []),
              ...(!unread && !d.covered ? [d.kind === 'onCall'
                ? (d.jobId ? im.onCallSaveHint : im.onCallSaveHintNoJob)
                : (d.jobId ? im.overtimeSaveHint : im.overtimeSaveHintNoJob)] : []),
              ...(!unread && !d.covered && d.kind === 'onCall' ? [im.onCallHoursHint] : []),
              ...(d.hours === 0 ? [im.supplementHoursHint] : []),
            ];
          const slip = d.slipLine;
          return payLine(j, {
            hintId: `${uid}-o${i}-${j}`, text: d.text, registered: d.registered, checked: d.checked, disabled: !d.entry, onCheck: on => setPick(j, { include: on }),
            controls: editable
              ? d.kind !== 'onCall' && field(j, 'hours', t.salary.overtimeHours, 'w-[64px]')
              : slip.hours != null && (
                <span className="shrink-0 font-mono tabular-nums">
                  {d.kind === 'onCall' ? im.onCallQuantity.replace('{n}', hoursText(slip.hours)) : `${hoursText(slip.hours)} ${t.common.hourUnit}`}
                </span>
              ),
            amount: editable ? field(j, 'amount', t.salary.overtimeAmount, 'w-[92px]') : formatCurrency(slip.amount),
            hint: hints.join(' ')
              .replace('{amount}', formatCurrency(d.storedAmount ?? slip.amount))
              .replace('{slip}', formatCurrency(d.slipAmount ?? slip.amount))
              .replace('{month}', monthText(r.month))
              .replace('{date}', dayText(d.date))
              .replace('{employer}', () => employerOf(d.jobId, r)),
            hintColor: !d.registered && (unread || d.covered) ? 'var(--warning)' : undefined,
          });
        })}
      </div>
    );
  };

  // ── Single-payslip detailed editor ──────────────────────────────
  const renderSingle = () => {
    const r = rows[0];
    const net = toNumber(r.net);
    const canImport = !Number.isNaN(net) && r.month.length > 0;
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--text-2)' }}>
          <span className="font-semibold text-[var(--text-1)]">{r.employer}</span>
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold" style={{ color: 'var(--accent)', background: 'var(--accent-bg)' }}>{providerName}</span>
        </div>

        {singleThumb && (
          <button
            type="button"
            onClick={() => openPreview(r.pageIndex)}
            className="group relative block w-full overflow-hidden rounded-[6px] border border-[var(--border)]"
            aria-label={im.clickToEnlarge}
          >
            <img src={singleThumb} alt={im.preview} className="w-full max-h-40 object-cover object-top" />
            <span className="absolute inset-0 flex items-center justify-center gap-1.5 text-[11px] font-semibold text-white opacity-0 group-hover:opacity-100 transition-opacity" style={{ background: 'var(--overlay-soft)' }}>
              <Maximize2 size={14} /> {im.clickToEnlarge}
            </span>
          </button>
        )}

        <div className="p-3 rounded-[6px] border border-[var(--border)] space-y-1">
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              value={r.net}
              onChange={e => updateRow(0, { net: e.target.value })}
              aria-label={im.extraNet}
              className="flex-1 min-w-0 h-10 px-2 rounded-[6px] text-[15px] font-semibold font-mono tabular-nums bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)]"
            />
            <span className="text-[13px] text-[var(--text-2)] shrink-0">kr</span>
          </div>
          <div className="text-[11px]" style={{ color: canImport ? 'var(--text-2)' : 'var(--negative)' }}>
            {canImport ? im.setsIncome : im.noNetFound}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-[11px] font-medium text-[var(--text-2)]">{im.month}</span>
            <input
              type="text"
              value={r.month}
              placeholder="2026-06"
              onChange={e => updateRow(0, { month: e.target.value })}
              className="mt-1 w-full h-9 px-2 rounded-[6px] text-[13px] font-mono tabular-nums bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)]"
            />
          </label>
          {figureInput(0, 'gross', im.extraGross)}
          {figureInput(0, 'tax', im.extraTax)}
          {figureInput(0, 'base', im.extraBase)}
          {figureInput(0, 'holidayPay', im.extraHolidayPay)}
        </div>

        {bonusSection(0)}

        {overtimeSection(0)}

        {refundSummary(r.month)}

        {r.month.length > 0 && payslips[r.month] && (
          <p className="text-[12px]" style={{ color: 'var(--warning)' }}>{im.overwriteNote}</p>
        )}

        {footer(canImport)}
      </div>
    );
  };

  // ── Batch archive list ──────────────────────────────────────────
  const renderBatch = () => {
    const allOn = rows.every(r => r.include);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-2)' }}>
            <span className="font-semibold text-[var(--text-1)]">{rows.length}</span> {im.payslipsFound}
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold" style={{ color: 'var(--accent)', background: 'var(--accent-bg)' }}>{providerName}</span>
          </div>
          <button
            onClick={() => setRows(rs => rs.map(r => ({ ...r, include: !allOn })))}
            className="text-[11px] font-semibold text-[var(--accent)]"
          >
            {allOn ? im.deselectAll : im.selectAll}
          </button>
        </div>

        <div className="max-h-[46vh] overflow-y-auto -mx-1 px-1 divide-y divide-[var(--border)]">
          {rows.map((r, i) => (
            <div key={r.pageIndex} className="py-2 space-y-1">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={r.include}
                  onChange={e => updateRow(i, { include: e.target.checked })}
                  className="accent-[var(--accent)] shrink-0"
                  aria-label={r.month}
                />
                <div className="w-[64px] shrink-0 text-[12px] font-mono tabular-nums text-[var(--text-1)]">{r.month}</div>
                <div className="flex-1 min-w-0 text-[11px] truncate" style={{ color: 'var(--text-3)' }}>{r.employer}</div>
                <div className="flex items-center gap-1 shrink-0">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={r.net}
                    onChange={e => updateRow(i, { net: e.target.value })}
                    disabled={!r.include}
                    aria-label={im.extraNet}
                    className="w-[92px] h-8 px-2 rounded-[6px] text-[12px] text-right font-mono tabular-nums bg-[var(--bg-elev)] border border-[var(--border)] text-[var(--text-1)] disabled:opacity-40"
                  />
                  <span className="text-[11px] text-[var(--text-3)]">kr</span>
                </div>
                <button
                  onClick={() => openPreview(r.pageIndex)}
                  className="p-1.5 rounded-md text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--bg-elev)] transition-colors shrink-0"
                  aria-label={`${im.view} ${r.month}`}
                >
                  <Maximize2 size={13} />
                </button>
              </div>
              {r.include && <div className="pl-6 space-y-2">{bonusSection(i)}{overtimeSection(i)}{refundSummary(r.month)}</div>}
            </div>
          ))}
        </div>

        <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{im.setsIncome}</p>

        {footer(validRows.length > 0)}
      </div>
    );
  };

  const footer = (canImport: boolean) => (
    <div className="flex gap-2 pt-1">
      <button
        onClick={onClose}
        className="flex-1 py-2.5 rounded-[6px] text-[13px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors"
      >
        {t.cancel}
      </button>
      <button
        onClick={doImport}
        disabled={!canImport}
        className="flex-1 py-2.5 rounded-[6px] text-[13px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {single ? im.importAction : `${im.importAction} (${validRows.length})`}
      </button>
    </div>
  );

  const content = (
    <>
      <ModalShell
        title={im.title}
        onClose={onClose}
        closeLabel={t.cancel}
        icon={<FileText size={16} className="text-[var(--accent)]" />}
        panelClassName={`${phase.kind === 'review' && !single ? 'sm:min-w-[520px] sm:max-w-lg' : 'sm:min-w-[400px] sm:max-w-md'} space-y-5 max-h-[90vh] overflow-y-auto`}
      >
        {phase.kind === 'idle' && (
          <>
            <p className="text-[13px] text-[var(--text-2)] leading-relaxed">{im.intro}</p>
            <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{im.supports}</p>

            {/* Payroll-provider picker — driven by the registry so new providers
                appear automatically. The first one is pre-selected. */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium" style={{ color: 'var(--text-2)' }}>{im.providerLabel}</div>
              <div role="radiogroup" aria-label={im.providerLabel} className="space-y-1.5">
                {PROVIDERS.map(p => {
                  const selected = p.id === providerId;
                  return (
                    <button
                      key={p.id}
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setProviderId(p.id)}
                      className="w-full flex items-center justify-between px-3 h-10 rounded-[6px] text-[13px] font-medium border transition-colors"
                      style={{
                        color: selected ? 'var(--accent)' : 'var(--text-1)',
                        background: selected ? 'var(--accent-bg)' : 'var(--bg-elev)',
                        borderColor: selected ? 'color-mix(in srgb, var(--accent) 35%, transparent)' : 'var(--border)',
                      }}
                    >
                      {p.name}
                      {selected && <Check size={15} />}
                    </button>
                  );
                })}
                <div className="px-3 h-9 flex items-center rounded-[6px] text-[12px] border border-dashed" style={{ color: 'var(--text-3)', borderColor: 'var(--border)' }}>
                  {im.moreProviders}
                </div>
              </div>
            </div>

            <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" onChange={onPick} className="hidden" />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-[6px] text-[13px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-colors"
            >
              <Upload size={14} /> {im.chooseFile}
            </button>
          </>
        )}

        {phase.kind === 'parsing' && (
          <div className="flex items-center gap-2 py-6 justify-center text-[13px] text-[var(--text-2)]">
            <Loader2 size={16} className="animate-spin" /> {im.parsing}
          </div>
        )}

        {phase.kind === 'error' && (
          <>
            <p className="text-[13px] text-[var(--negative)] leading-relaxed">{phase.message}</p>
            <button
              onClick={() => setPhase({ kind: 'idle' })}
              className="w-full py-2.5 rounded-[6px] text-[13px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors"
            >
              {im.chooseFile}
            </button>
          </>
        )}

        {phase.kind === 'review' && (single ? renderSingle() : renderBatch())}
      </ModalShell>

      {/* Full-size preview lightbox — own focus trap so Escape closes it first */}
      {preview && ReactDOM.createPortal(
        // The dialog fills the screen, so a click on it is a backdrop click; Escape closes it too.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
        <div
          ref={lightboxRef}
          role="dialog"
          aria-modal="true"
          aria-label={im.preview}
          className="fixed inset-0 z-[60] bg-black/85 flex flex-col items-center overflow-y-auto p-4 sm:p-8"
          onClick={() => setPreview(null)}
        >
          <button
            onClick={() => setPreview(null)}
            aria-label={im.closePreview}
            className="self-end sticky top-0 p-2 rounded-md text-white/80 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X size={20} />
          </button>
          <div role="presentation" className="flex flex-col gap-4 items-center" onClick={e => e.stopPropagation()}>
            {preview.url ? (
              <img src={preview.url} alt={im.preview} className="max-w-full sm:max-w-2xl rounded-[4px] shadow-lg" />
            ) : (
              <div className="flex items-center gap-2 text-[13px] text-white/80 py-10">
                <Loader2 size={16} className="animate-spin" /> {im.loadingPreview}
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );

  return content;
}
