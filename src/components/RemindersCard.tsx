import { useEffect, useId, useState } from 'react';
import { useLocation } from 'react-router';
import { Bell, ChevronDown, ChevronRight } from 'lucide-react';
import { format } from 'date-fns';
import { useFinance } from '../context/FinanceContext';
import { useReminders } from '../hooks/useReminders';
import {
  ALLOWED_WHEN, DEFAULT_SETTINGS, N_RANGE, REPEAT_DAYS, WHEN_DEFAULT_N,
  type ReminderId, type ReminderSetting, type ReminderStatus, type WhenType,
} from '../lib/reminders';
import { PROVIDER_NAME } from '../lib/holdings/model';
import { dateFnsLocale } from '../i18n/locale';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { Switch } from './ui/ToggleRow';

const FIELD_CLASS = 'w-full rounded-[8px] px-3 h-10 text-[14px] outline-none border';
const FIELD_STYLE = { background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' } as const;
const LABEL_CLASS = 'block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2';

/** A number field that keeps what the user types and commits a clamped value
 *  on blur or Enter, so typing "30" in a 7–90 field is not cut off at "3".
 *  The parent keys it on the stored value, so an outside change resets the draft. */
function NumberField({ id, value, min, max, onCommit }: { id: string; value: number; min: number; max: number; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const commit = () => {
    const n = Number(draft);
    const next = Number.isFinite(n) && draft.trim() !== '' ? Math.min(max, Math.max(min, Math.round(n))) : value;
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
      className={`${FIELD_CLASS} tabular-nums`}
      style={FIELD_STYLE}
    />
  );
}

/**
 * Innstillinger → Påminnelser: per import reminder an on/off switch and, behind
 * the row, when it fires (type + day), the time and whether it repeats.
 */
export default function RemindersCard() {
  const { t, lang, payday, holdings, reminders, setReminderSetting } = useFinance();
  const { statuses } = useReminders();
  const location = useLocation();
  const [openId, setOpenId] = useState<ReminderId | null>(null);
  const r = t.reminders;
  const st = r.settings;
  const locale = dateFnsLocale(lang);
  const baseId = useId();

  // The bell's "Innstillinger" link lands on /settings#reminders.
  useEffect(() => {
    if (location.hash === '#reminders') document.getElementById('reminders')?.scrollIntoView({ block: 'start' });
  }, [location.hash]);

  const provider = PROVIDER_NAME[holdings.provider ?? ''] ?? holdings.provider ?? '';
  const nameOf = (id: ReminderId) => r[id].name;

  function summary(s: ReminderSetting): string {
    if (!s.on) return st.off;
    const when = s.when === 'afterPayday'
      ? (s.n === 0 ? st.summary.afterPayday0 : s.n === 1 ? st.summary.afterPayday1 : st.summary.afterPayday.replace('{n}', String(s.n)))
      : st.summary[s.when].replace('{n}', String(s.n));
    const parts = [when, st.summaryTime.replace('{time}', s.time)];
    if (s.repeat) parts.push(st.summaryRepeat.replace('{n}', String(REPEAT_DAYS)));
    return parts.join(' · ');
  }

  function nextLine(s: ReminderStatus): string | null {
    if (!s.setting.on) return null;
    if (!s.used) return s.id === 'card' ? r.card.notUsed : st.notUsed;
    if (s.due) return s.id === 'card' ? r.card.dueNow : st.dueNow;
    if (!s.next) return null;
    const d = new Date(s.next.y, s.next.m - 1, s.next.d, s.next.h, s.next.mi);
    return st.next.replace('{when}', format(d, st.nextFormat, { locale }));
  }

  return (
    <Card padding="lg" className="md:col-span-12 scroll-mt-24" id="reminders">
      <SectionLabel as="h2" icon={<Bell />}>{st.title}</SectionLabel>
      <p className="mt-1 mb-3 text-[13px]" style={{ color: 'var(--text-3)' }}>{st.desc}</p>
      {statuses.map((s) => {
        // Show the stored setting (not the payday fallback) so the user sees what they chose.
        const setting = reminders.items[s.id] ?? DEFAULT_SETTINGS[s.id];
        const isOpen = openId === s.id;
        const panelId = `${baseId}-${s.id}`;
        const update = (patch: Partial<ReminderSetting>) => setReminderSetting(s.id, { ...setting, ...patch });
        const setWhen = (when: WhenType) => update({ when, n: when === setting.when ? setting.n : WHEN_DEFAULT_N[when] });
        const [lo, hi] = N_RANGE[setting.when];
        const next = nextLine(s);
        return (
          <div key={s.id} className="border-t" style={{ borderColor: 'var(--rule)' }}>
            <div className="flex items-center gap-3 py-4">
              <button
                type="button"
                onClick={() => setOpenId(isOpen ? null : s.id)}
                aria-expanded={isOpen}
                aria-controls={panelId}
                aria-label={st.expand.replace('{name}', nameOf(s.id))}
                className="flex-1 min-w-0 flex items-start gap-3 text-left"
              >
                <span className="mt-0.5 shrink-0" style={{ color: 'var(--text-3)' }}>
                  {isOpen ? <ChevronDown size={16} strokeWidth={1.75} /> : <ChevronRight size={16} strokeWidth={1.75} />}
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium" style={{ color: 'var(--text-1)' }}>
                    {nameOf(s.id)}
                    {s.id === 'holdings' && provider && (
                      <span className="ml-2 text-[13px] font-normal" style={{ color: 'var(--text-3)' }}>{provider}</span>
                    )}
                  </span>
                  <span className="block mt-0.5 text-[13px]" style={{ color: 'var(--text-2)' }}>{summary(setting)}</span>
                </span>
              </button>
              <Switch label={nameOf(s.id)} checked={setting.on} onChange={(on) => update({ on })} />
            </div>

            {isOpen && (
              <div id={panelId} className="pb-5 sm:pl-7">
                <div className="grid grid-cols-2 sm:grid-cols-[1.3fr_0.7fr_0.7fr_1.6fr] gap-4">
                  <div className="col-span-2 sm:col-span-1">
                    <label htmlFor={`${panelId}-when`} className={LABEL_CLASS} style={{ color: 'var(--text-2)' }}>{st.when}</label>
                    <select
                      id={`${panelId}-when`}
                      value={setting.when}
                      onChange={(e) => setWhen(e.target.value as WhenType)}
                      className={FIELD_CLASS}
                      style={FIELD_STYLE}
                    >
                      {ALLOWED_WHEN[s.id].map((w) => (
                        <option key={w} value={w} disabled={w === 'afterPayday' && !(payday >= 1)}>{st.whenOption[w]}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${panelId}-n`} className={LABEL_CLASS} style={{ color: 'var(--text-2)' }}>{st.nLabel[setting.when]}</label>
                    <NumberField key={`${setting.when}-${setting.n}`} id={`${panelId}-n`} value={setting.n} min={lo} max={hi} onCommit={(n) => update({ n })} />
                  </div>
                  <div>
                    <label htmlFor={`${panelId}-time`} className={LABEL_CLASS} style={{ color: 'var(--text-2)' }}>{st.time}</label>
                    <input
                      id={`${panelId}-time`}
                      type="time"
                      value={setting.time}
                      onChange={(e) => { if (e.target.value) update({ time: e.target.value }); }}
                      className={`${FIELD_CLASS} tabular-nums`}
                      style={FIELD_STYLE}
                    />
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <label htmlFor={`${panelId}-repeat`} className={LABEL_CLASS} style={{ color: 'var(--text-2)' }}>{st.repeat}</label>
                    <select
                      id={`${panelId}-repeat`}
                      value={setting.repeat ? 'repeat' : 'once'}
                      onChange={(e) => update({ repeat: e.target.value === 'repeat' })}
                      className={FIELD_CLASS}
                      style={FIELD_STYLE}
                    >
                      <option value="once">{st.repeatOnce}</option>
                      <option value="repeat">{st.repeatEvery.replace('{n}', String(REPEAT_DAYS))}</option>
                    </select>
                  </div>
                </div>
                {setting.when === 'afterPayday' && !(payday >= 1) && (
                  <p className="mt-3 text-[12.5px]" style={{ color: 'var(--warning)' }}>{st.noPayday}</p>
                )}
                {next && <p className="mt-3 text-[13px]" style={{ color: 'var(--accent)' }}>{next}</p>}
              </div>
            )}
          </div>
        );
      })}
    </Card>
  );
}
