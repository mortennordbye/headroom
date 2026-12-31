import { useState } from 'react';
import { Smartphone } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { usePushDevice } from '../hooks/usePushDevice';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { Switch } from './ui/ToggleRow';

const TIME_CLASS = 'rounded-[8px] px-2 h-9 w-[92px] text-[13px] outline-none border tabular-nums';
const TIME_STYLE = { background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' } as const;

/**
 * Innstillinger → Varsler på denne enheten: turn push on for this browser, send
 * a test, and set the device's quiet hours. The reminders themselves are set in
 * RemindersCard; this card only decides whether this device gets them as push.
 */
export default function PushDeviceCard() {
  const { t } = useFinance();
  const d = t.reminders.device;
  const { state, quiet, busy, enable, disable, sendTest, setQuiet } = usePushDevice();
  const [note, setNote] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);

  if (state === 'loading') return null;

  const blocked = state === 'install' ? d.installFirst : state === 'unsupported' ? d.unsupported : state === 'denied' ? d.denied : null;
  const on = state === 'on';
  const quietOn = quiet.start !== null && quiet.end !== null;

  const toggle = async (next: boolean) => {
    setNote(null);
    if (!next) { await disable(); return; }
    if (!(await enable())) setNote({ text: d.error, tone: 'warn' });
  };
  const test = async () => {
    setNote(null);
    setNote((await sendTest()) ? { text: d.testSent, tone: 'ok' } : { text: d.testFailed, tone: 'warn' });
  };

  return (
    <Card padding="lg" className="md:col-span-12">
      <SectionLabel as="h2" icon={<Smartphone />}>{d.title}</SectionLabel>
      <p className="mt-1 mb-3 text-[13px]" style={{ color: 'var(--text-3)' }}>{d.desc}</p>

      <div className="border-t flex items-center gap-3 py-4" style={{ borderColor: 'var(--rule)' }}>
        <div className="flex-1 min-w-0">
          <span className="block text-[14px] font-medium" style={{ color: 'var(--text-1)' }}>{d.push}</span>
          {blocked ? (
            <span className="block mt-0.5 text-[13px]" style={{ color: 'var(--warning)' }}>{blocked}</span>
          ) : (
            <span className="block mt-0.5 text-[13px]" style={{ color: 'var(--text-2)' }}>
              {on ? d.on : d.off}
              {on && (
                <>
                  {' · '}
                  <button type="button" onClick={() => void test()} disabled={busy} className="underline underline-offset-[3px] disabled:opacity-50" style={{ color: 'var(--accent)' }}>
                    {d.test}
                  </button>
                </>
              )}
            </span>
          )}
          {note && (
            <span className="block mt-1 text-[12.5px]" style={{ color: note.tone === 'ok' ? 'var(--accent)' : 'var(--warning)' }}>{note.text}</span>
          )}
        </div>
        <Switch label={d.push} checked={on} onChange={(next) => void toggle(next)} disabled={!!blocked} busy={busy} />
      </div>

      {on && (
        <div className="border-t flex items-center gap-3 py-4 flex-wrap" style={{ borderColor: 'var(--rule)' }}>
          <div className="flex-1 min-w-[200px]">
            <span className="block text-[14px] font-medium" style={{ color: 'var(--text-1)' }}>{d.quiet}</span>
            <span className="block mt-0.5 text-[13px]" style={{ color: 'var(--text-2)' }}>{quietOn ? d.quietDesc : d.quietOff}</span>
          </div>
          {quietOn && (
            <div className="flex items-center gap-2">
              <input
                type="time"
                aria-label={d.quietFrom}
                value={quiet.start ?? ''}
                onChange={(e) => { if (e.target.value) void setQuiet({ start: e.target.value, end: quiet.end }); }}
                className={TIME_CLASS}
                style={TIME_STYLE}
              />
              <span className="text-[13px]" style={{ color: 'var(--text-2)' }}>{d.quietTo}</span>
              <input
                type="time"
                aria-label={d.quietUntil}
                value={quiet.end ?? ''}
                onChange={(e) => { if (e.target.value) void setQuiet({ start: quiet.start, end: e.target.value }); }}
                className={TIME_CLASS}
                style={TIME_STYLE}
              />
            </div>
          )}
          <Switch
            label={d.quiet}
            checked={quietOn}
            onChange={(next) => void setQuiet(next ? { start: '22:00', end: '07:00' } : { start: null, end: null })}
          />
        </div>
      )}
    </Card>
  );
}
