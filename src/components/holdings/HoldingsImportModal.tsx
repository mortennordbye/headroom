import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { AlertTriangle, ArrowRight, Bookmark, ChevronRight, Download, Plus, Upload } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { useFinance } from '../../context/FinanceContext';
import { dateFnsLocale } from '../../i18n/locale';
import { ModalShell } from '../ui/ModalShell';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import {
  accountLabel, HOLDING_TARGETS, isAksjesparekonto, isEmptyAccount, planHoldingsMerge, PROVIDER_NAME, withKnownAccounts,
  type HoldingTarget, type HoldingsImport,
} from '../../lib/holdings/model';
import { accountIdFromFileName, decodeCsvBytes, NordnetCsvError, parseNordnetCsvFiles } from '../../lib/holdings/nordnetCsv';
import { accountTotals, unknownMoves } from '../../lib/holdings/flows';
import {
  isNordnetTransactionsCsv, parseNordnetExportFiles, parseNordnetTransactionsCsv,
} from '../../lib/holdings/nordnetTransactions';
import { BOOKMARK_VERSION, buildNordnetBookmarklet } from '../../lib/holdings/nordnetLink';

type Step = 'pick' | 'fetch' | 'review';
type Method = 'link' | 'csv';

/**
 * Import holdings from a broker. Three steps: pick the provider, get the figures
 * (one-click bookmark or CSV files), check the changes. Nothing is saved until
 * "Oppdater". Files are read in the browser and never uploaded.
 *
 * `initial` is an import that arrived from the bookmark (URL fragment); the
 * modal then opens on the review step.
 */
export default function HoldingsImportModal({ onClose, initial, initialError }: {
  onClose: () => void;
  initial?: HoldingsImport | null;
  initialError?: string | null;
}) {
  const { t, lang, assets, pension, holdings, formatCurrencyShort, applyHoldingsImport, dataReady } = useFinance();
  const h = t.holdings;
  const m = h.modal;

  const [step, setStep] = useState<Step>(initial ? 'review' : initialError ? 'fetch' : 'pick');
  const [method, setMethod] = useState<Method>('link');
  // The import as read, and the targets the user picked in the review. The
  // review derives from these and the stored accounts, so a bookmark that opens
  // the modal before the data has loaded still gets the stored targets.
  const [raw, setRaw] = useState<HoldingsImport | null>(initial ?? null);
  const [picked, setPicked] = useState<Record<string, HoldingTarget>>({});
  const imp = useMemo(() => {
    if (!raw) return null;
    const known = withKnownAccounts(raw, holdings);
    return { ...known, accounts: known.accounts.map(a => (picked[a.id] ? { ...a, target: picked[a.id] } : a)) };
  }, [raw, holdings, picked]);
  const [fromCsv, setFromCsv] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bookmarkRef = useRef<HTMLAnchorElement>(null);

  // React refuses `javascript:` URLs in JSX, so the bookmark's href is set on
  // the DOM node. Dragging the link to the bookmarks bar copies this href.
  const bookmarklet = useMemo(
    () => buildNordnetBookmarklet(`${window.location.origin}/assets`, h.bookmarklet),
    [h.bookmarklet],
  );
  useEffect(() => {
    bookmarkRef.current?.setAttribute('href', bookmarklet);
  }, [bookmarklet, step, method]);

  const readFiles = async (files: FileList | File[]) => {
    const list = [...files];
    if (list.length === 0) return;
    setError(null);
    const read: { name: string; text: string }[] = [];
    for (const f of list) {
      const text = decodeCsvBytes(new Uint8Array(await f.arrayBuffer()));
      try {
        if (isNordnetTransactionsCsv(text)) parseNordnetTransactionsCsv(text, accountIdFromFileName(f.name));
        else parseNordnetCsvFiles([{ name: f.name, text }]);
      } catch (e) {
        const code = e instanceof NordnetCsvError ? e.code : null;
        const msg = code === 'bad-number' ? m.csvBadNumber : code === 'no-account' ? m.csvNoAccount : m.csvError;
        setError(msg.replace('{file}', f.name));
        return;
      }
      read.push({ name: f.name, text });
    }
    setRaw(parseNordnetExportFiles(read));
    setPicked({});
    setFromCsv(true);
    setStep('review');
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    void readFiles(e.dataTransfer.files);
  };

  const setTarget = (id: string, target: HoldingTarget) => setPicked(prev => ({ ...prev, [id]: target }));

  // One day for the preview and the apply, so a review left open past midnight
  // applies what it showed.
  const [today] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const dateLocale = dateFnsLocale(lang);
  const longDate = useCallback((d: string) => format(parseISO(d), 'd. MMM yyyy', { locale: dateLocale }), [dateLocale]);
  const plan = useMemo(() => (imp ? planHoldingsMerge(holdings, imp, today) : {}), [imp, holdings, today]);
  // "INNLEGG VP 5. jan. 2023, … +2 til": the moves that leave deposits unknown.
  const movesText = useCallback((moves: { d: string; type: string }[], more: number) =>
    [moves.map(r => `${r.type} ${longDate(r.d)}`).join(', '), more > 0 ? m.moreRows.replace('{n}', String(more)) : ''].filter(Boolean).join(' '),
  [longDate, m.moreRows]);
  const changes = useMemo(() => {
    // `to` null: the figure stays as it is; `note` explains a row.
    const rows: { label: string; from: number; to: number | null; note?: string }[] = [];
    if (plan.portfolio !== undefined) {
      rows.push({ label: h.targets.portfolio, from: assets.portfolio, to: plan.portfolio });
      // Per aksjesparekonto with unknown deposits: how its part was taken, and why.
      // A securities move is named as the cause; else (no or stale transactions)
      // a current bookmark or the transactions CSV is the way out.
      const importAgain = !fromCsv && (imp?.bookmarkVersion ?? 0) < BOOKMARK_VERSION ? m.gainUnknownBookmark : m.gainUnknown;
      const askNotes = (plan.unknownAsks ?? []).map(u => {
        const acc = imp?.accounts.find(a => a.id === u.id) ?? holdings.accounts.find(a => a.id === u.id) ?? { id: u.id, type: '' };
        const account = accountLabel(acc, m.accountFallback);
        const part = u.part === 'held' ? m.gainAskHeld.replace('{date}', longDate(u.at ?? today))
          : u.part === 'estimate' ? m.gainAskEstimate : u.moves.length > 0 ? m.gainAskNoCost : m.gainAskUnknown;
        const cause = u.moves.length > 0 ? m.gainAskMoves.replace('{rows}', movesText(u.moves, u.moreMoves)) : importAgain;
        return `${part.replace('{account}', account)} ${cause}`;
      });
      const depositsNote = plan.askDeposits === undefined ? undefined
        : plan.askPeriod
          ? m.gainFromDeposits
            .replace('{amount}', formatCurrencyShort(plan.askDeposits))
            .replace('{from}', longDate(plan.askPeriod.from))
            .replace('{to}', longDate(plan.askPeriod.to))
          : m.gainFromProvider.replace('{amount}', formatCurrencyShort(plan.askDeposits));
      rows.push({
        label: t.unrealizedGain, from: assets.unrealizedGain, to: plan.gainUnknown ? null : plan.unrealizedGain ?? 0,
        note: [...askNotes, depositsNote].filter(Boolean).join(' ') || undefined,
      });
    }
    if (plan.pkb !== undefined) rows.push({ label: h.targets.pkb, from: pension.pkbBalance ?? 0, to: plan.pkb });
    if (plan.ips !== undefined) rows.push({ label: h.targets.ips, from: pension.ipsBalance, to: plan.ips });
    if (plan.otp !== undefined) rows.push({ label: h.targets.otp, from: pension.otpBalance, to: plan.otp });
    return rows;
  }, [plan, assets.portfolio, assets.unrealizedGain, pension.pkbBalance, pension.ipsBalance, pension.otpBalance, h.targets, t.unrealizedGain, m, formatCurrencyShort, longDate, movesText, fromCsv, imp, holdings.accounts, today]);

  const transactions = imp?.transactions ?? [];
  const txOnly = !!imp && imp.accounts.length === 0 && transactions.length > 0;
  const txLabel = (id: string) => {
    const known = imp?.accounts.find(a => a.id === id) ?? holdings.accounts.find(a => a.id === id);
    return accountLabel(known ?? { id, type: '' }, m.accountFallback);
  };

  const apply = () => {
    if (!imp) return;
    applyHoldingsImport(imp, today);
    onClose();
  };

  const stepLabel = (n: number, title: string) => (
    <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{m.step.replace('{n}', String(n))} · {title}</p>
  );

  const providerButton = (
    <button
      type="button"
      onClick={() => setStep('fetch')}
      className="w-full flex items-center gap-3 px-3 py-3 rounded-[6px] border text-left transition-colors hover:bg-[var(--bg-raised)]"
      style={{ borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)', background: 'var(--bg-elev)' }}
    >
      <span className="grid place-items-center w-8 h-8 rounded-[6px] text-[14px] font-semibold shrink-0" style={{ background: 'var(--accent-bg)', color: 'var(--accent)' }}>{PROVIDER_NAME.nordnet.charAt(0)}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-semibold text-[var(--text-1)]">{PROVIDER_NAME.nordnet}</span>
        <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>{m.nordnetSub}</span>
      </span>
      <ChevronRight size={16} className="text-[var(--accent)]" />
    </button>
  );

  return (
    <ModalShell
      title={m.title}
      onClose={onClose}
      closeLabel={t.cancel}
      icon={<Download size={16} className="text-[var(--accent)]" />}
      panelClassName="sm:min-w-[460px] sm:max-w-lg space-y-5 max-h-[90vh] overflow-y-auto"
    >
      {step === 'pick' && (
        <>
          {stepLabel(1, m.pickTitle)}
          <div className="space-y-2">
            {providerButton}
            <div className="flex items-center gap-3 px-3 py-3 rounded-[6px] border border-dashed opacity-60" style={{ borderColor: 'var(--border)' }}>
              <span className="grid place-items-center w-8 h-8 rounded-[6px] shrink-0" style={{ background: 'var(--bg-raised)', color: 'var(--text-3)' }}><Plus size={14} /></span>
              <span>
                <span className="block text-[13px] font-semibold text-[var(--text-2)]">{m.otherProvider}</span>
                <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>{m.otherProviderSub}</span>
              </span>
            </div>
          </div>
        </>
      )}

      {step === 'fetch' && (
        <>
          {stepLabel(2, m.fetchTitle)}
          <SegmentedControl
            items={[{ value: 'link', label: m.methodLink }, { value: 'csv', label: m.methodCsv }]}
            value={method}
            onChange={(v) => { setMethod(v); setError(null); }}
            ariaLabel={m.fetchTitle}
          />

          {method === 'link' ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{m.firstTime}</div>
                <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>{m.dragHint}</p>
                {/* Draggable bookmark. A click inside Headroom does nothing but explain. */}
                {/* eslint-disable-next-line jsx-a11y/anchor-is-valid -- href is set on the node (React blocks javascript: URLs) */}
                <a
                  ref={bookmarkRef}
                  href="#"
                  draggable
                  onClick={(e) => { e.preventDefault(); setError(m.dragNotClick); }}
                  title={m.dragNotClick}
                  className="inline-flex items-center gap-2 h-8 px-4 rounded-full text-[12px] font-semibold cursor-grab select-none"
                  style={{ background: 'var(--brass)', color: 'var(--bg-page)', boxShadow: '0 0 0 4px color-mix(in srgb, var(--brass) 20%, transparent)' }}
                >
                  <Bookmark size={13} /> {m.bookmarkName}
                </a>
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{m.everyTime}</div>
                <ol className="list-decimal pl-5 space-y-1.5 text-[13px]" style={{ color: 'var(--text-2)' }}>
                  <li>{m.linkStep1}</li>
                  <li>{m.linkStep2}</li>
                  <li>{m.linkStep3}</li>
                </ol>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{m.linkPrivacy}</p>
              <p className="text-[11px]" style={{ color: 'var(--text-2)' }}>{m.linkFallback}</p>
            </div>
          ) : (
            <div className="space-y-4">
              <ol className="list-decimal pl-5 space-y-1.5 text-[13px]" style={{ color: 'var(--text-2)' }}>
                <li>{m.csvStep1}</li>
                <li>{m.csvStep2}</li>
                <li>{m.csvStep3}</li>
                <li>{m.csvStep4}</li>
              </ol>
              <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" multiple className="hidden" onChange={(e) => { if (e.target.files) void readFiles(e.target.files); e.target.value = ''; }} />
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
                <span className="text-[13px] font-semibold text-[var(--text-1)]">{m.dropFiles}</span>
                <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{m.dropSub}</span>
              </button>
              <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{m.filesLocal}</p>
            </div>
          )}

          {error && <p role="alert" className="text-[12px] leading-relaxed" style={{ color: 'var(--negative)' }}>{error}</p>}
          <div className="flex justify-end">
            {/* Opened from the outdated-bookmark warning: back goes to the import that was read. */}
            <Button variant="ghost" size="sm" onClick={() => { setError(null); setStep(raw ? 'review' : 'pick'); }}>{m.back}</Button>
          </div>
        </>
      )}

      {step === 'review' && imp && (
        <>
          {stepLabel(3, imp.accounts.length > 0 ? `${m.reviewTitle} · ${m.accountsRead.replace('{n}', String(imp.accounts.length))}` : m.reviewTitle)}
          {!fromCsv && (imp.bookmarkVersion ?? 0) < BOOKMARK_VERSION && (
            <div className="flex items-center gap-2 border bg-[var(--warning-bg)] border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-[6px] px-3 py-2.5 text-[12px] text-[var(--warning)]">
              <AlertTriangle size={14} className="shrink-0" aria-hidden />
              <p className="flex-1 font-medium">{m.bookmarkOutdated}</p>
              <button type="button" onClick={() => { setMethod('link'); setStep('fetch'); }} className="underline underline-offset-2 font-semibold">
                {m.bookmarkRenew}
              </button>
            </div>
          )}
          {fromCsv && imp.accounts.length > 0 && <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{m.csvTypeHint}</p>}
          <div className="space-y-2">
            {imp.accounts.map(a => {
              const empty = isEmptyAccount(a);
              const n = a.holdings.filter(x => x.kind !== 'cash').length;
              return (
                <div key={a.id} className="rounded-[6px] border px-3 py-2.5 flex flex-wrap items-center gap-2 justify-between" style={{ borderColor: 'var(--border)', background: 'var(--bg-card)', opacity: empty ? 0.6 : 1 }}>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-[var(--text-1)] [overflow-wrap:anywhere]">{accountLabel(a, m.accountFallback)}</span>
                    <span className="block text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {empty ? m.empty : `${m.positions.replace('{n}', String(n))} · ${formatCurrencyShort(a.holdings.reduce((s, x) => s + x.value, 0))}`}
                    </span>
                  </span>
                  {!empty && (
                    <label className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {m.targetLabel}
                      <select
                        value={a.target}
                        onChange={(e) => setTarget(a.id, e.target.value as HoldingTarget)}
                        className="h-8 rounded-[6px] border px-2 text-[12px] bg-[var(--bg-raised)] text-[var(--text-1)]"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        {HOLDING_TARGETS.map(tg => <option key={tg} value={tg}>{h.targets[tg]}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              );
            })}
          </div>

          {transactions.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{m.transactionsTitle}</div>
              {transactions.map(tx => {
                const totals = accountTotals(tx.flows);
                // Cost-valued moves make the deposits unknown on an aksjesparekonto only.
                const known = imp?.accounts.find(a => a.id === tx.id) ?? holdings.accounts.find(a => a.id === tx.id);
                const ask = !!known && isAksjesparekonto(known);
                const moves = unknownMoves(tx.flows, ask);
                const why = moves.rows.length > 0 ? movesText(moves.rows, moves.more) : '';
                return (
                  <div key={tx.id} className="rounded-[6px] border px-3 py-2.5" style={{ borderColor: 'var(--border)', background: 'var(--bg-card)' }}>
                    <span className="block text-[13px] font-semibold text-[var(--text-1)] [overflow-wrap:anywhere]">{txLabel(tx.id)}</span>
                    <span className="block text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {m.txRead.replace('{n}', String(tx.read)).replace('{from}', longDate(tx.flows.from)).replace('{to}', longDate(tx.flows.to))}
                    </span>
                    <span className="block text-[11px] font-mono" style={{ color: 'var(--text-2)' }}>
                      {(why ? m.txSummaryUnknown.replace('{rows}', why) : m.txSummary).replace('{net}', formatCurrencyShort(totals.deposits - totals.withdrawals)).replace('{div}', formatCurrencyShort(totals.dividends))}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{m.changes}</div>
            {txOnly ? (
              <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{m.txOnly}</p>
            ) : changes.length === 0 ? (
              <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{m.noChanges}</p>
            ) : changes.map(r => (
              <div key={r.label}>
                <div className="grid grid-cols-[1fr_auto_auto_auto] gap-2 items-center text-[13px]">
                  <span style={{ color: 'var(--text-2)' }}>{r.label}</span>
                  <span className="font-mono text-right" style={{ color: 'var(--text-3)' }}>{formatCurrencyShort(r.from)}</span>
                  {r.to === null ? (
                    <span className="col-span-2 text-right text-[12px]" style={{ color: 'var(--text-3)' }}>{m.unchanged}</span>
                  ) : (
                    <>
                      <ArrowRight size={12} className="text-[var(--text-3)]" />
                      <span className="font-mono text-right text-[var(--text-1)]">{formatCurrencyShort(r.to)}</span>
                    </>
                  )}
                </div>
                {r.note && <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-3)' }}>{r.note}</p>}
              </div>
            ))}
          </div>
          {!txOnly && <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{m.reviewNote}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setStep('fetch')}>{m.back}</Button>
            <Button variant="primary" size="sm" onClick={apply} disabled={!dataReady || (changes.length === 0 && transactions.length === 0)}>{m.apply}</Button>
          </div>
        </>
      )}
    </ModalShell>
  );
}
