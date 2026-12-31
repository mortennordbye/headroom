import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { useCompanyFormat } from './companyFormat';

/** A labelled choice of month (1-12), beside the number fields of the company model. */
export function MonthField({ label, value, onChange }: { label: string; value: number; onChange: (month: number) => void }) {
  const { month } = useCompanyFormat();
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block mb-2 text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{label}</label>
      <div className="relative">
        <select
          id={id}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-full h-10 pl-3 pr-9 rounded-[8px] text-[14px] border appearance-none"
          style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
        >
          {Array.from({ length: 12 }, (_, i) => month(i + 1)).map((name, i) => <option key={name} value={i + 1}>{name[0].toUpperCase() + name.slice(1)}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-3)' }} />
      </div>
    </div>
  );
}
