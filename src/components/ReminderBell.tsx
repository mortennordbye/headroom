import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Bell, CreditCard, FileText, Landmark, TrendingUp } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { useReminders } from '../hooks/useReminders';
import { nextDay, REMINDER_IDS, type ReminderId, type ReminderStatus } from '../lib/reminders';
import { useImportHash } from '../hooks/useImportHash';
import { reminderCopy } from '../lib/reminderCopy';
import { PROVIDER_NAME } from '../lib/holdings/model';
import { dateFnsLocale } from '../i18n/locale';
import { Button } from './ui/Button';

const PayslipImportModal = lazy(() => import('./PayslipImportModal'));
const SkatteetatenImportModal = lazy(() => import('./SkatteetatenImportModal'));
const HoldingsImportModal = lazy(() => import('./holdings/HoldingsImportModal'));

const ICON: Record<ReminderId, ReactNode> = {
  payslip: <FileText size={14} strokeWidth={1.75} />,
  skatteetaten: <Landmark size={14} strokeWidth={1.75} />,
  holdings: <TrendingUp size={14} strokeWidth={1.75} />,
  card: <CreditCard size={14} strokeWidth={1.75} />,
};

/**
 * The header bell: a count of the imports that are due, and a panel that lists
 * them. Each item opens the right import dialog (or the card with a bill to pay), or hides the reminder until
 * tomorrow ("Senere") or until its next scheduled time ("Ikke denne gangen").
 */
export default function ReminderBell() {
  const { t, lang, payday, skatteetaten, holdings, snoozeReminder, skipReminder } = useFinance();
  const { statuses, now } = useReminders();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState<ReminderId | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const r = t.reminders;
  const locale = dateFnsLocale(lang);
  const due = statuses.filter((s) => s.due);

  // Close on a click outside and on Escape (focus back to the bell).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); buttonRef.current?.focus(); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const copy = (s: ReminderStatus) => reminderCopy(s, {
    r,
    locale,
    payday,
    skatteetatenLastMonth: skatteetaten?.lastMonth ?? null,
    holdingsImportedAt: holdings.importedAt,
    providerName: PROVIDER_NAME[holdings.provider ?? ''] ?? holdings.provider ?? '',
    now,
  });

  // A card bill is paid in the bank, so its button shows the card instead of an import.
  const startImport = (id: ReminderId) => {
    // The panel closes with the focus in it: the import dialog gives it back to the bell.
    if (open) buttonRef.current?.focus();
    setOpen(false);
    if (id === 'card') void navigate('/assets#debt');
    else setImporting(id);
  };

  // A tapped push opens the app at /#reminder=<id> (public/push-sw.js), or, when
  // the app is already open, posts that address to it: open the import either way.
  const openFromLink = (id: string) => {
    if ((REMINDER_IDS as readonly string[]).includes(id)) startImport(id as ReminderId);
  };
  useImportHash('reminder=', openFromLink);
  const linkRef = useRef(openFromLink);
  useEffect(() => { linkRef.current = openFromLink; });
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const data: unknown = e.data;
      if (typeof data !== 'object' || data === null) return;
      const { type, url } = data as { type?: unknown; url?: unknown };
      if (type !== 'headroom-open' || typeof url !== 'string') return;
      const m = /#reminder=([a-z]+)$/.exec(url);
      if (m) linkRef.current(m[1]);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);
  const label = due.length > 0 ? r.bellCount.replace('{n}', String(due.length)) : r.bell;

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative grid place-items-center w-8 h-8 rounded-[6px] border transition-colors"
        style={{
          borderColor: due.length > 0 ? 'var(--brass-dim)' : 'var(--border)',
          color: due.length > 0 ? 'var(--brass)' : 'var(--text-2)',
        }}
      >
        <Bell size={16} strokeWidth={2} />
        {due.length > 0 && (
          <span
            aria-hidden
            className="absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-full font-mono text-[10px] font-semibold leading-[17px] text-center"
            style={{ background: 'var(--brass)', color: 'var(--bg)' }}
          >
            {due.length}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={r.panelTitle}
          className="fixed left-3 right-3 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-10 sm:w-[400px] z-30 rounded-[8px] border shadow-[0_18px_50px_rgba(0,0,0,0.55)]"
          style={{ background: 'var(--bg-elev)', borderColor: 'var(--brass-dim)' }}
        >
          <div className="flex items-baseline justify-between px-4 pt-3.5 pb-2.5 border-b" style={{ borderColor: 'var(--rule)' }}>
            <span className="font-serif text-[20px]" style={{ color: 'var(--text-1)' }}>{r.panelTitle}</span>
            <button
              type="button"
              onClick={() => { setOpen(false); void navigate('/settings#reminders'); }}
              className="text-[12px] underline-offset-2 hover:underline"
              style={{ color: 'var(--text-2)' }}
            >
              {r.settingsLink}
            </button>
          </div>
          {due.length === 0 ? (
            <p className="px-4 py-5 text-[13px]" style={{ color: 'var(--text-2)' }}>{r.empty}</p>
          ) : (
            <ul>
              {due.map((s) => {
                const c = copy(s);
                return (
                  <li key={s.id} className="flex gap-3 px-4 py-3.5 border-b last:border-b-0" style={{ borderColor: 'var(--rule)' }}>
                    <span
                      aria-hidden
                      className="shrink-0 grid place-items-center w-[30px] h-[30px] rounded-full"
                      style={{ background: 'color-mix(in srgb, var(--brass) 16%, transparent)', color: 'var(--brass)' }}
                    >
                      {ICON[s.id]}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium" style={{ color: 'var(--text-1)' }}>{c.title}</p>
                      <p className="mt-0.5 text-[12.5px]" style={{ color: 'var(--text-2)' }}>{c.body}</p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <Button size="sm" variant="primary" onClick={() => startImport(s.id)}>{c.action}</Button>
                        <Button size="sm" variant="ghost" onClick={() => snoozeReminder(s.id, nextDay(now))}>{r.later}</Button>
                        {s.period && (
                          <Button size="sm" variant="ghost" onClick={() => skipReminder(s.id, s.period as string)}>{r.skip}</Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <Suspense fallback={null}>
        {importing === 'payslip' && <PayslipImportModal onClose={() => setImporting(null)} />}
        {importing === 'skatteetaten' && <SkatteetatenImportModal onClose={() => setImporting(null)} onDone={() => setImporting(null)} />}
        {importing === 'holdings' && <HoldingsImportModal onClose={() => setImporting(null)} />}
      </Suspense>
    </div>
  );
}
