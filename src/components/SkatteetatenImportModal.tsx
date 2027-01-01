import { useEffect, useMemo, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { usePct } from '../hooks/usePct';
import { intlLocale } from '../i18n/locale';
import { ModalShell } from './ui/ModalShell';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import { BookmarkletInstructions, BookmarkletLink, BookmarkWaitingNotice, FileDropZone, ImportStepLabel, OutdatedBookmarkNotice } from './import/BookmarkletParts';
import type { TaxCard } from '../lib/forskuddstrekk';
import { isOutdatedBookmark } from '../lib/bookmarklet/link';
import { bookmarkletSource, buildSkatteetatenBookmarklet, SKATTEETATEN_BOOKMARK_VERSION } from '../lib/skatteetaten/bookmarklet';
import {
  applySkatteetatenIncomes, applySkatteetatenPayslips, monthTotals, parseSkatteetatenExport, planSkatteetatenImport, SkatteetatenFormatError,
  type SkatteetatenExport,
} from '../lib/skatteetaten/model';

/** 'YYYY-MM-DD' → local Date (no UTC shift). */
const dayDate = (d: string) => new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));

type Method = 'link' | 'file';

/**
 * Import from Skatteetaten in two steps: get the data (the bookmark, or the
 * file the console code downloads), then review what changes. Nothing is saved
 * until the import button. `onDone` gets the confirmation text.
 *
 * `initial` is an import that arrived from the bookmark (URL fragment); the
 * window then opens on the review. `initialError` opens step 1 with the error.
 * `waiting`: the bookmark opened the window from another site, and the data
 * comes when the user clicks it again on Skatteetaten.
 */
export default function SkatteetatenImportModal({ onClose, onDone, initial, initialError, waiting }: {
  onClose: () => void;
  onDone: (message: string) => void;
  initial?: { exp: SkatteetatenExport; bookmarkVersion: number } | null;
  initialError?: string | null;
  waiting?: boolean;
}) {
  const { t, lang, payslips, storedMonthlyIncomes, taxCard, formatCurrencyShort, applySkatteetatenImport, dataReady } = useFinance();
  const { fmtPct } = usePct();
  const m = t.salaryPage.skatteetaten;
  const locale = intlLocale(lang);

  const [step, setStep] = useState<'fetch' | 'review'>(initial ? 'review' : 'fetch');
  const [method, setMethod] = useState<Method>('link');
  const [exp, setExp] = useState<SkatteetatenExport | null>(initial?.exp ?? null);
  // The bookmark's version when the import came from the link; null from a file.
  const [linkVersion, setLinkVersion] = useState<number | null>(initial ? initial.bookmarkVersion : null);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [copied, setCopied] = useState(false);
  const step2Ref = useRef<HTMLParagraphElement>(null);

  const bookmarklet = useMemo(
    () => buildSkatteetatenBookmarklet(`${window.location.origin}/salary`, m.bookmarklet),
    [m.bookmarklet],
  );
  const source = useMemo(() => bookmarkletSource(), []);
  const reviewing = step === 'review' && exp !== null;
  // Step 1 unmounts when the review appears; keep keyboard focus inside the dialog.
  useEffect(() => {
    if (reviewing) step2Ref.current?.focus();
  }, [reviewing]);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    // The console code's file is tens of kB; refuse anything far larger before reading it.
    if (f.size > 5_000_000) {
      setError(m.readError);
      return;
    }
    try {
      setExp(parseSkatteetatenExport(await f.text()));
      setLinkVersion(null);
      setStep('review');
    } catch (e) {
      if (e instanceof SkatteetatenFormatError) {
        const detail = /\(([^)]*)\)\.?$/.exec(e.message)?.[1] ?? e.message;
        setError(e.code === 'old-version' ? m.oldFile : m.formatError.replace('{detail}', detail));
      } else {
        setError(m.readError);
      }
    }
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
    !c ? m.taxCardNone : c.kind === 'table' ? `${t.salaryPage.taxCardTable} ${c.table}` : fmtPct(c.pct);
  const shortDate = (d: string) => dayDate(d).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

  const doImport = () => {
    if (!exp || !plan || !dataReady) return;
    applySkatteetatenImport({
      payslips: applySkatteetatenPayslips(payslips, plan, monthTotals(exp)),
      monthlyIncomes: applySkatteetatenIncomes(storedMonthlyIncomes, plan),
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
      panelClassName={`${reviewing ? 'sm:min-w-[600px] sm:max-w-2xl' : 'sm:min-w-[460px] sm:max-w-lg'} space-y-5 max-h-[90vh] overflow-y-auto`}
    >
      {step === 'fetch' && (
        <>
          <ImportStepLabel>{m.step1}</ImportStepLabel>
          {waiting && <BookmarkWaitingNotice text={m.waiting} />}
          <SegmentedControl
            items={[{ value: 'link', label: m.methodLink }, { value: 'file', label: m.methodFile }]}
            value={method}
            onChange={(v) => { setMethod(v); setError(null); }}
            ariaLabel={m.step1}
          />

          {method === 'link' ? (
            <BookmarkletInstructions
              firstTime={m.firstTime}
              dragHint={m.dragHint}
              link={<BookmarkletLink href={bookmarklet} label={m.bookmarkName} hint={m.dragNotClick} onClickHint={() => setError(m.dragNotClick)} />}
              everyTime={m.everyTime}
              steps={[m.linkStep1, m.linkStep2, m.linkStep3]}
              privacy={m.linkPrivacy}
              fallback={m.linkFallback}
            />
          ) : (
            <div className="space-y-4">
              <ol className="list-decimal pl-5 space-y-1.5 text-[13px]" style={{ color: 'var(--text-2)' }}>
                <li>{m.fileStep1}</li>
                <li>{m.fileStep2}</li>
                <li>{m.fileStep3}</li>
              </ol>
              <FileDropZone accept=".json,application/json" title={m.dropFile} onFiles={(files) => void readFile(files[0])} />
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{m.filePrivacy}</p>
              <details className="text-[12px]" style={{ color: 'var(--text-2)' }}>
                <summary className="cursor-pointer select-none">{m.showCode}</summary>
                <div className="mt-2 space-y-2">
                  <pre className="max-h-32 overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg-elev)] p-2 text-[10.5px] font-mono whitespace-pre-wrap break-all text-[var(--text-1)]">{source}</pre>
                  <Button variant="secondary" size="sm" onClick={() => void copy()}>{copied ? m.copied : m.copy}</Button>
                </div>
              </details>
            </div>
          )}

          {error && <p role="alert" className="text-[12px] leading-relaxed" style={{ color: 'var(--negative)' }}>{error}</p>}
          {/* Opened from the outdated-bookmark notice: back goes to the import that was read. */}
          {exp && (
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => { setError(null); setStep('review'); }}>{m.back}</Button>
            </div>
          )}
        </>
      )}

      {reviewing && plan && exp && (
        <>
          {/* Focus lands here when the review appears; it is not a control, so no focus ring (the global :focus-visible rule beats the class). */}
          <p ref={step2Ref} tabIndex={-1} className="text-[12px]" style={{ color: 'var(--text-2)', outline: 'none' }}>{m.step2.replace('{date}', shortDate(exp.fetchedAt))}</p>
          {linkVersion !== null && isOutdatedBookmark(linkVersion, SKATTEETATEN_BOOKMARK_VERSION) && (
            <OutdatedBookmarkNotice text={m.bookmarkOutdated} action={m.bookmarkRenew} onRenew={() => { setMethod('link'); setError(null); setStep('fetch'); }} />
          )}
          <div className="flex flex-wrap gap-2">
            {pill(m.countNew.replace('{n}', String(nNew)), 'var(--positive)', 'var(--positive-bg)')}
            {pill(m.countChanged.replace('{n}', String(nChanged)), 'var(--warning)', 'var(--warning-bg)')}
            {pill(m.countSame.replace('{n}', String(nSame)), 'var(--text-2)', 'var(--surface-4)')}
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
                    <th className="py-1.5 pr-2 font-semibold text-right">{m.colNet}</th>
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
                      <td className="py-2 pr-2 text-right font-mono tabular-nums text-[var(--text-1)] whitespace-nowrap">
                        {figure(c.before?.net, c.after.net)}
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
            <Button variant="ghost" onClick={() => setStep('fetch')}>{m.back}</Button>
            <Button variant="secondary" onClick={onClose}>{t.cancel}</Button>
            <Button variant="primary" onClick={doImport} disabled={!dataReady}>{importLabel}</Button>
          </div>
        </>
      )}
    </ModalShell>
  );
}
