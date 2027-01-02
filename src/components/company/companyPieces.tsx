import { useEffect, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { parseLocaleNumber } from '../../lib/validators';
import { useFinance } from '../../context/FinanceContext';
import { FitText } from '../ui/FitText';

/** Small pieces shared by the company model's blocks. */

export function Row({ label, sub, value, muted, emphasis }: { label: string; sub?: ReactNode; value: ReactNode; muted?: boolean; emphasis?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-t first:border-t-0" style={{ borderColor: 'var(--border)' }}>
      <span className={`text-[13px] min-w-0 [overflow-wrap:anywhere] ${emphasis ? 'font-semibold' : ''}`} style={{ color: muted ? 'var(--text-3)' : emphasis ? 'var(--text-1)' : 'var(--text-2)' }}>
        {label}
        {sub != null && <span className="ml-2 text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{sub}</span>}
      </span>
      <span className={`font-mono tabular-nums shrink-0 ${emphasis ? 'text-[15px] font-semibold' : 'text-[13px]'}`} style={{ color: muted ? 'var(--text-3)' : 'var(--text-1)' }}>
        {value}
      </span>
    </div>
  );
}

export function Stat({ label, value, sub, color }: { label: string; value: string; sub?: ReactNode; color?: string }) {
  return (
    <div className="rounded-[8px] px-3 py-2.5" style={{ background: 'var(--surface-2)' }}>
      <div className="text-[10px] font-medium uppercase tracking-[0.1em] [overflow-wrap:anywhere]" style={{ color: 'var(--text-3)' }}>{label}</div>
      <FitText className="text-[16px] md:text-[18px] leading-tight font-semibold font-mono tabular-nums mt-1" style={{ color: color ?? 'var(--text-1)' }}>
        {value}
      </FitText>
      {sub && <div className="text-[10px] font-mono mt-0.5" style={{ color: 'var(--text-3)' }}>{sub}</div>}
    </div>
  );
}

export function FlexBar({
  segs, fmt, legendFmt = fmt,
}: {
  segs: Array<{ key: string; label: string; value: number; color: string; hint: string }>;
  fmt: (v: number) => string;
  legendFmt?: (v: number) => string;
}) {
  const shown = segs.filter((s) => s.value > 0);
  return (
    <div>
      <div className="h-3 rounded-[3px] overflow-hidden flex gap-[2px]" style={{ background: 'var(--bg-elev)' }}>
        {shown.map((s) => (
          <div key={s.key} style={{ flex: s.value, background: s.color }} title={`${s.label}: ${fmt(s.value)} · ${s.hint}`} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[11px]" style={{ color: 'var(--text-2)' }}>
        {segs.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ background: s.color }} />
            {s.label} <span className="tabular-nums font-mono font-medium" style={{ color: s.value < 0 ? 'var(--negative)' : 'var(--text-1)' }}>{legendFmt(s.value)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function Badge({ children, tone }: { children: ReactNode; tone?: 'brass' }) {
  return (
    <span
      className="text-[10px] font-medium px-1.5 py-0.5 rounded"
      style={tone === 'brass'
        ? { background: 'var(--warning-bg)', color: 'var(--brass)' }
        : { background: 'var(--surface-5)', color: 'var(--text-2)' }}
    >
      {children}
    </span>
  );
}

export function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex items-center justify-center w-7 h-7 rounded-[6px] hover:bg-[var(--bg-2)] [&_svg]:w-3.5 [&_svg]:h-3.5"
      style={{ color: 'var(--text-3)' }}
    >
      {children}
    </button>
  );
}

export function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
      <Plus size={13} strokeWidth={2.5} />
      {children}
    </button>
  );
}

/** Small inline number field with a local draft, committed on blur or Enter.
 *  `accept`, when given, rejects a value (the draft goes back to the stored one). */
export function InlineNumber({ value, onCommit, suffix, ariaLabel, accept }: { value: number; onCommit: (v: number) => void; suffix: string; ariaLabel: string; accept?: (v: number) => boolean }) {
  const { lang } = useFinance();
  const [draft, setDraft] = useState(String(value));
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(String(value)); }, [value]);
  const commit = () => { const n = parseLocaleNumber(draft, lang); if (Number.isFinite(n) && (!accept || accept(n))) onCommit(n); else setDraft(String(value)); };
  return (
    <span className="inline-flex items-center gap-1">
      <input
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
        className="w-12 h-6 px-1.5 rounded-[4px] text-[12px] font-mono text-right outline-none border"
        style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
      />
      <span>{suffix}</span>
    </span>
  );
}

/** Labelled text field with a local draft, committed on blur. */
export function TextRow({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(value); }, [value]);
  return (
    <label className="block">
      <span className="block mb-2 text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{label}</span>
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onCommit(draft.trim())}
        className="w-full h-10 px-3 rounded-[8px] text-[14px] outline-none border"
        style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
      />
    </label>
  );
}

/** One bar of a list on a shared scale: name and basis, the bar, the value and its share. */
export function BarRow({ label, sub, value, max, color, valueText, share }: {
  label: string;
  sub?: string;
  value: number;
  max: number;
  color: string;
  valueText: string;
  share?: string;
}) {
  const width = max > 0 ? Math.min(100, Math.max(0, value) / max * 100) : 0;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)] gap-x-4 gap-y-1 items-center py-1.5">
      <div className="min-w-0 text-[13px] [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>
        <span className="block">{label}</span>
        {sub && <span className="block text-[11px]" style={{ color: 'var(--text-3)' }}>{sub}</span>}
      </div>
      <div className="flex items-center gap-2 min-w-0">
        <div className="h-3 rounded-[3px] shrink-0" style={{ width: `calc((100% - 16rem) * ${(width / 100).toFixed(4)})`, minWidth: value > 0 ? 3 : 0, background: color }} />
        <span className="text-[12px] font-mono tabular-nums whitespace-nowrap" style={{ color: 'var(--text-1)' }}>
          {valueText}{share && <span style={{ color: 'var(--text-3)' }}> · {share}</span>}
        </span>
      </div>
    </div>
  );
}
