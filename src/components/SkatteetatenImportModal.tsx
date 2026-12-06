import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Bookmark, Download, Upload } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { intlLocale } from '../i18n/locale';
import { ModalShell } from './ui/ModalShell';
import { Button } from './ui/Button';
import type { TaxCard } from '../lib/forskuddstrekk';
import { bookmarkletHref, bookmarkletSource } from '../lib/skatteetaten/bookmarklet';
import {
  applySkatteetatenPayslips, monthTotals, parseSkatteetatenExport, planSkatteetatenImport, SkatteetatenFormatError,
  type SkatteetatenExport,
} from '../lib/skatteetaten/model';

/** 'YYYY-MM-DD' → local Date (no UTC shift). */
const dayDate = (d: string) => new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));

/**
 * Import from Skatteetaten in two steps: get the file with the bookmarklet,
 * then review what changes. The file is read in the browser; nothing is saved
 * until the import button. `onDone` gets the confirmation text.
 */
export default function SkatteetatenImportModal({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const { t, lang, payslips, taxCard, formatCurrencyShort, applySkatteetatenImport } = useFinance();
  const m = t.salaryPage.skatteetaten;
  const locale = intlLocale(lang);

  const [exp, setExp] = useState<SkatteetatenExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bookmarkRef = useRef<HTMLAnchorElement>(null);
  const step2Ref = useRef<HTMLParagraphElement>(null);

  // React refuses `javascript:` URLs in JSX, so the href is set on the node.
  useEffect(() => {
    bookmarkRef.current?.setAttribute('href', bookmarkletHref());
  }, [exp]);
  const source = useMemo(() => bookmarkletSource(), []);
  // Step 1 unmounts when the file is read; keep keyboard focus inside the dialog.
  useEffect(() => {
    if (exp) step2Ref.current?.focus();
  }, [exp]);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    // The bookmarklet's file is tens of kB; refuse anything far larger before reading it.
    if (f.size > 5_000_000) {
      setError(m.readError);
      return;
    }
    try {
      setExp(parseSkatteetatenExport(await f.text()));
    } catch (e) {
      if (e instanceof SkatteetatenFormatError) {
        const detail = /\(([^)]*)\)\.?$/.exec(e.message)?.[1] ?? e.message;
        setError(m.formatError.replace('{detail}', detail));
      } else {
        setError(m.readError);
      }
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    void readFile(e.dataTransfer.files[0]);
  };

  const copy = async () => {
    try {
      await navigator.clipboard?.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable: the code block stays selectable.
    }
  };

  const plan = useMemo(() => (exp ? planSkatteetatenImport(exp, payslips, taxCard) : null), [exp, payslips, taxCard]);
  const count = (k: 'new' | 'changed' | 'same') => plan?.months.filter(c => c.kind === k).length ?? 0;
  const nNew = count('new');
  const nChanged = count('changed');
  const nSame = count('same');
  const rows = useMemo(
    () => (plan?.months ?? []).filter(c => c.kind !== 'same').sort((a, b) => b.month.localeCompare(a.month)),
    [plan],
  );

  const cardText = (c: TaxCard | null) =>
    !c ? m.taxCardNone : c.kind === 'table' ? `${t.salaryPage.taxCardTable} ${c.table}` : `${c.pct.toLocaleString(locale)} %`;
  const shortDate = (d: string) => dayDate(d).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

  const doImport = () => {
    if (!exp || !plan) return;
    applySkatteetatenImport({
      payslips: applySkatteetatenPayslips(payslips, plan, monthTotals(exp)),
      taxCard: plan.taxCard?.after ?? null,
      data: plan.data,
    });
    const parts: string[] = [];
    if (nNew > 0 && nChanged > 0) parts.push(m.doneMonthsBoth.replace('{new}', String(nNew)).replace('{changed}', String(nChanged)));
    else if (nNew > 0) parts.push(m.doneMonthsNew.replace('{n}', String(nNew)));
    else if (nChanged > 0) parts.push(m.doneMonthsChanged.replace('{n}', String(nChanged)));
    if (plan.taxCard) parts.push(m.doneTaxCard);
    if (plan.data.settlements.length > 0) parts.push(m.doneSettlements.replace('{n}', String(plan.data.settlements.length)));
    onDone(parts.length
      ? m.done.replace('{parts}', new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts))
      : m.doneEmpty);
    onClose();
  };

  const nImport = nNew + nChanged;
  const importLabel = nImport === 0 ? m.importPlain : nImport === 1 ? m.importOne : m.importN.replace('{n}', String(nImport));
  const pill = (text: string, color: string, bg: string) => (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold" style={{ color, background: bg }}>{text}</span>
  );
  const kr = (n: number) => formatCurrencyShort(n);
  // A changed figure shows «before →» over «after»; an unchanged one only the value.
  const figure = (before: number | undefined, after: number) => (
    before !== undefined && Math.abs(before - after) >= 1
      ? <><span className="block">{kr(before)} →</span><span className="block">{kr(after)}</span></>
      : kr(after)
  );

  const settlements = plan?.data.settlements ?? [];
  const extraLine = plan ? [
    settlements.length === 1 ? m.settlementsPartOne.replace('{first}', String(settlements[0].year))
      : settlements.length > 1 ? m.settlementsPart
        .replace('{n}', String(settlements.length))
        .replace('{first}', String(settlements[0].year))
        .replace('{last}', String(settlements[settlements.length - 1].year))
        : '',
    plan.data.prognosis ? m.prognosisPart.replace('{year}', String(plan.data.prognosis.year)) : '',
  ].filter(Boolean).join(' · ') : '';

  return (
    <ModalShell
      title={m.title}
      onClose={onClose}
      closeLabel={t.cancel}
      icon={<Download size={16} className="text-[var(--accent)]" />}
      panelClassName={`${plan ? 'sm:min-w-[600px] sm:max-w-2xl' : 'sm:min-w-[460px] sm:max-w-lg'} space-y-5 max-h-[90vh] overflow-y-auto`}
    >
      {!plan && (
        <>
          <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{m.step1}</p>
          <ol className="list-decimal pl-5 space-y-2.5 text-[13px]" style={{ color: 'var(--text-2)' }}>
            <li className="space-y-2">
              <span className="block">{m.dragIntro}</span>
              {/* Draggable bookmark. A click inside Headroom does nothing but explain. */}
              {/* eslint-disable-next-line jsx-a11y/anchor-is-valid -- href is set on the node (React blocks javascript: URLs) */}
              <a
                ref={bookmarkRef}
                href="#"
                draggable
                onClick={(e) => { e.preventDefault(); setHint(true); }}
                title={m.dragNotClick}
                className="inline-flex items-center gap-2 h-8 px-4 rounded-full text-[12px] font-semibold cursor-grab select-none"
                style={{ background: 'var(--brass)', color: 'var(--bg-page)', boxShadow: '0 0 0 4px color-mix(in srgb, var(--brass) 20%, transparent)' }}
              >
                <Bookmark size={13} /> {m.bookmarkName}
              </a>
              {hint && <span role="status" className="block text-[12px]" style={{ color: 'var(--warning)' }}>{m.dragNotClick}</span>}
            </li>
            <li>{m.stepLogin}</li>
            <li>{m.stepClick}</li>
            <li>{m.stepDrop}</li>
          </ol>

          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ''; }} />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className="w-full flex flex-col items-center gap-1 py-6 rounded-[8px] border border-dashed transition-colors"
            style={{ borderColor: dragOver ? 'var(--accent)' : 'var(--brass-dim)', background: dragOver ? 'var(--accent-bg)' : 'transparent' }}
          >
            <Upload size={16} className="text-[var(--text-2)]" />
            <span className="text-[13px] text-[var(--text-2)]">
              {m.dropFile} <span className="underline underline-offset-2 font-semibold text-[var(--text-1)]">{m.chooseFile}</span>
            </span>
          </button>
          {error && <p role="alert" className="text-[12px] leading-relaxed" style={{ color: 'var(--negative)' }}>{error}</p>}
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{m.privacy}</p>

          <details className="text-[12px]" style={{ color: 'var(--text-2)' }}>
            <summary className="cursor-pointer select-none">{m.fallbackTitle}</summary>
            <div className="mt-2 space-y-2">
              <p>{m.fallbackHelp}</p>
              <pre className="max-h-32 overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg-elev)] p-2 text-[10.5px] font-mono whitespace-pre-wrap break-all text-[var(--text-1)]">{source}</pre>
              <Button variant="secondary" size="sm" onClick={() => void copy()}>{copied ? m.copied : m.copy}</Button>
            </div>
          </details>
        </>
      )}

      {plan && exp && (
        <>
          <p ref={step2Ref} tabIndex={-1} className="text-[12px] outline-none" style={{ color: 'var(--text-2)' }}>{m.step2.replace('{date}', shortDate(exp.fetchedAt))}</p>
          <div className="flex flex-wrap gap-2">
            {pill(m.countNew.replace('{n}', String(nNew)), 'var(--positive)', 'var(--positive-bg)')}
            {pill(m.countChanged.replace('{n}', String(nChanged)), 'var(--warning)', 'var(--warning-bg)')}
            {pill(m.countSame.replace('{n}', String(nSame)), 'var(--text-3)', 'var(--surface-4)')}
          </div>

          {rows.length > 0 && (
            <div className="max-h-[40vh] overflow-y-auto -mx-1 px-1">
              <table className="w-full text-[12px]">
                <thead>
                  <tr className="sticky top-0 bg-[var(--bg-card)] text-[10px] uppercase tracking-wider text-left" style={{ color: 'var(--text-3)' }}>
                    <th className="py-1.5 pr-2 font-semibold">{m.colMonth}</th>
                    <th className="py-1.5 pr-2 font-semibold">{m.colFrom}</th>
                    <th className="py-1.5 pr-2 font-semibold text-right">{m.colGross}</th>
                    <th className="py-1.5 pr-2 font-semibold text-right">{m.colTax}</th>
                    <th className="py-1.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {rows.map(c => (
                    <tr key={c.month} className="align-top">
                      <td className="py-2 pr-2 font-mono tabular-nums text-[var(--text-1)] whitespace-nowrap">{c.month}</td>
                      <td className="py-2 pr-2" style={{ color: 'var(--text-2)' }}>
                        {c.employers.join(' + ')}
                        {c.holidayPaid > 0 && m.holidayPaid.replace('{amount}', kr(c.holidayPaid))}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono tabular-nums text-[var(--text-1)] whitespace-nowrap">
                        {figure(c.before?.gross, c.after.gross)}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono tabular-nums text-[var(--text-1)] whitespace-nowrap">
                        {figure(c.before?.tax, c.after.tax)}
                      </td>
                      <td className="py-2 text-right">
                        {c.kind === 'new'
                          ? pill(m.statusNew, 'var(--positive)', 'var(--positive-bg)')
                          : pill(m.statusChanged, 'var(--warning)', 'var(--warning-bg)')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="space-y-1 text-[12px]" style={{ color: 'var(--text-2)' }}>
            {plan.taxCard && (
              <p>{m.taxCardLine
                .replace('{year}', String(plan.taxCard.after.year))
                .replace('{before}', cardText(plan.taxCard.before))
                .replace('{after}', cardText(plan.taxCard.after))}</p>
            )}
            {extraLine && <p>{extraLine}</p>}
          </div>
          <p className="text-[12px] leading-relaxed" style={{ color: 'var(--warning)' }}>{m.reviewNote}</p>

          <div className="flex gap-2 justify-end">
            <Button variant="secondary" onClick={onClose}>{t.cancel}</Button>
            <Button variant="primary" onClick={doImport}>{importLabel}</Button>
          </div>
        </>
      )}
    </ModalShell>
  );
}
