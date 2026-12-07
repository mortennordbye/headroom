import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Bell, FileText, Landmark, TrendingUp } from 'lucide-react';
import { format } from 'date-fns';
import { useFinance } from '../context/FinanceContext';
import { useReminders } from '../hooks/useReminders';
import { daysSince, nextDay, type ReminderId, type ReminderStatus } from '../lib/reminders';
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
};

const monthDate = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
const dayDate = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The header bell: a count of the imports that are due, and a panel that lists
 * them. Each item opens the right import dialog, or hides the reminder until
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

  const monthName = (month: string) => format(monthDate(month), 'LLLL', { locale });
  const dayLabel = (day: string) => format(dayDate(day), r.dayFormat, { locale });

  function copy(s: ReminderStatus): { title: string; body: string; action: string } {
    if (s.id === 'payslip') {
      const month = s.month ?? '';
      const paydayDay = payday >= 1 && month
        ? `${month}-${String(Math.min(payday, new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate())).padStart(2, '0')}`
        : null;
      return {
        title: r.payslip.title.replace('{month}', monthName(month)),
        body: paydayDay ? r.payslip.bodyPayday.replace('{date}', dayLabel(paydayDay)) : r.payslip.body.replace('{month}', monthName(month)),
        action: r.payslip.action,
      };
    }
    if (s.id === 'skatteetaten') {
      return {
        title: r.skatteetaten.title,
        body: r.skatteetaten.body
          .replace('{last}', skatteetaten?.lastMonth ? monthName(skatteetaten.lastMonth) : '–')
          .replace('{month}', capitalize(monthName(s.month ?? ''))),
        action: r.skatteetaten.action,
      };
    }
    const at = holdings.importedAt ?? '';
    return {
      title: r.holdings.title.replace('{provider}', PROVIDER_NAME[holdings.provider ?? ''] ?? holdings.provider ?? ''),
      body: r.holdings.body.replace('{date}', at ? dayLabel(at) : '–').replace('{days}', String(daysSince(at, now) ?? 0)),
      action: r.holdings.action,
    };
  }

  const startImport = (id: ReminderId) => { setOpen(false); setImporting(id); };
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
