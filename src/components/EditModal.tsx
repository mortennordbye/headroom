import { useState, useRef, useId, type Ref, type ReactNode } from 'react';
import { useFinance } from '../context/FinanceContext';
import { ModalShell } from './ui/ModalShell';
import { MonthPicker } from './ui/MonthPicker';
import { normalizeMonthOrDay } from '../lib/dateInput';

export interface ModalFieldOption {
  value: string;
  label: string;
}

export interface ModalField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'checkbox' | 'month' | 'monthpicker';
  value: string;
  placeholder?: string;
  options?: ModalFieldOption[]; // required when type === 'select'
  suggestions?: string[];       // text fields only — populates a <datalist> for autocomplete
  hint?: string;                // optional helper text rendered under the field
  /** For type === 'monthpicker': 'month' (YYYY-MM) or 'day' (YYYY-MM-DD). */
  pickerMode?: 'month' | 'day';
  /** Show this field only when the predicate holds for the current values
   *  (e.g. a manual-amount field that's irrelevant once a source is picked).
   *  Hidden fields keep their value in state; they're just not rendered. */
  showWhen?: (values: Record<string, string>) => boolean;
  /** Options that follow the current values (select fields); wins over `options`. */
  optionsFor?: (values: Record<string, string>) => ModalFieldOption[];
  /** A hint that follows the current values; wins over `hint`. */
  hintFor?: (values: Record<string, string>) => string;
}

interface EditModalProps {
  title: string;
  fields: ModalField[];
  /** `changed` says whether the user changed a field: an untouched one shows the value from when
   *  the dialog opened, which can have moved on since (a posting, another client). */
  onSave: (values: Record<string, string>, changed: (key: string) => boolean) => void;
  onCancel: () => void;
  cancelLabel?: string;
  saveLabel?: string;
  error?: string;
  /** Optional content rendered above the fields (e.g. a quick-pick chip row). */
  header?: ReactNode;
  /** Adjust the other values when one field changes (e.g. a checkbox that implies a select value). */
  transform?: (values: Record<string, string>, changedKey: string) => Record<string, string>;
}

export default function EditModal({ title, fields, onSave, onCancel, cancelLabel, saveLabel, error, header, transform }: EditModalProps) {
  const { t } = useFinance();
  const [values, setValues] = useState<Record<string, string>>(
    () => Object.fromEntries(fields.map(f => [f.key, f.value]))
  );
  const firstInputRef = useRef<HTMLInputElement | HTMLSelectElement>(null);
  const formId = useId();
  const fieldId = (key: string) => `${formId}-${key}`;
  const actualCancelLabel = cancelLabel ?? t.cancel;
  const actualSaveLabel = saveLabel ?? t.save;

  // Dirty = any field diverged from its initial value; used to guard a
  // backdrop mis-tap from discarding a half-typed edit.
  const [initialValues] = useState(values);
  // An error belongs to the values it was given for: any change hides it.
  const [submitted, setSubmitted] = useState(values);
  const isDirty = fields.some(f => values[f.key] !== initialValues[f.key]);
  // Fields can conditionally hide based on the current values (e.g. a manual
  // field that's moot once a source is selected). Hidden fields keep their value.
  const visibleFields = fields.filter(f => !f.showWhen || f.showWhen(values));
  const setValue = (key: string, v: string) => setValues(prev => {
    const next = { ...prev, [key]: v };
    return transform ? transform(next, key) : next;
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(values);
    // Canonicalise month-picker fields (2022-7-15 → 2022-07-15, 15.07.2022 →
    // 2022-07-15) so each caller's own validation sees a tidy value. Genuinely
    // unparseable input is left as-is for the caller to reject.
    const canonical = { ...values };
    for (const f of fields) {
      if (f.type === 'monthpicker') {
        const n = normalizeMonthOrDay(canonical[f.key], f.pickerMode ?? 'month');
        if (n !== null) canonical[f.key] = n;
      }
    }
    onSave(canonical, key => values[key] !== initialValues[key]);
  };

  return (
    <ModalShell
      title={title}
      onClose={onCancel}
      closeLabel={t.cancel}
      panelClassName="sm:min-w-[360px] sm:max-w-sm space-y-5"
      initialFocus={firstInputRef}
      preventBackdropClose={isDirty}
      footer={
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 py-2.5 rounded-[6px] text-[13px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors"
          >
            {actualCancelLabel}
          </button>
          <button
            type="submit"
            form={formId}
            className="flex-1 py-2.5 rounded-[6px] text-[13px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-opacity"
          >
            {actualSaveLabel}
          </button>
        </div>
      }
    >
        <div className="space-y-3">
          {header}
          <form id={formId} onSubmit={handleSubmit} className="space-y-3">
          {visibleFields.map((field, idx) => field.type === 'checkbox' ? (
            <div key={field.key} className="space-y-1.5">
              <label htmlFor={fieldId(field.key)} className="flex items-center gap-2 cursor-pointer">
                <input
                  id={fieldId(field.key)}
                  type="checkbox"
                  checked={values[field.key] === 'true'}
                  onChange={(e) => setValue(field.key, e.target.checked ? 'true' : 'false')}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span className="text-[13px] text-[var(--text-1)]">{field.label}</span>
              </label>
              {(field.hintFor ? field.hintFor(values) : field.hint) && (
                <p className="text-[11px] leading-snug text-[var(--text-2)] normal-case tracking-normal pl-6">{field.hintFor ? field.hintFor(values) : field.hint}</p>
              )}
            </div>
          ) : (
            <div key={field.key} className="space-y-1.5">
              <label htmlFor={fieldId(field.key)} className="text-[11px] font-medium text-[var(--text-2)] uppercase tracking-wide">
                {field.label}
              </label>
              {field.type === 'select' ? (
                <select
                  id={fieldId(field.key)}
                  ref={idx === 0 ? (firstInputRef as Ref<HTMLSelectElement>) : undefined}
                  value={values[field.key]}
                  onChange={(e) => setValue(field.key, e.target.value)}
                  className="w-full bg-[var(--bg-raised)] border border-[var(--border)] rounded-[6px] px-4 py-3 text-[14px] text-[var(--text-1)] focus:outline-none focus:ring-2 focus:ring-[var(--positive)]"
                >
                  {(field.optionsFor ? field.optionsFor(values) : field.options ?? []).map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              ) : field.type === 'monthpicker' ? (
                <MonthPicker
                  id={fieldId(field.key)}
                  inputRef={idx === 0 ? (firstInputRef as Ref<HTMLInputElement>) : undefined}
                  value={values[field.key]}
                  placeholder={field.placeholder}
                  mode={field.pickerMode ?? 'month'}
                  onChange={(v) => setValue(field.key, v)}
                />
              ) : (
                <>
                  <input
                    id={fieldId(field.key)}
                    ref={idx === 0 ? (firstInputRef as Ref<HTMLInputElement>) : undefined}
                    type={field.type}
                    inputMode={field.type === 'number' ? 'decimal' : undefined}
                    value={values[field.key]}
                    placeholder={field.placeholder}
                    autoComplete={field.suggestions ? 'off' : undefined}
                    onChange={(e) => setValue(field.key, e.target.value)}
                    className="w-full bg-[var(--bg-raised)] border border-[var(--border)] rounded-[6px] px-4 py-3 text-[14px] font-mono text-[var(--text-1)] focus:outline-none focus:ring-2 focus:ring-[var(--positive)] placeholder:text-[var(--text-2)] placeholder:font-sans"
                  />
                  {field.suggestions && field.suggestions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {field.suggestions.map(s => {
                        const active = values[field.key].trim() === s;
                        return (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setValue(field.key, s)}
                            className="px-2 py-1 rounded-[4px] text-[11px] font-medium transition-colors border"
                            style={{
                              background: active ? 'var(--accent-bg)' : 'transparent',
                              color: active ? 'var(--accent)' : 'var(--text-2)',
                              borderColor: active ? 'color-mix(in srgb, var(--accent) 35%, transparent)' : 'var(--border)',
                            }}
                          >
                            {s}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
              {(field.hintFor ? field.hintFor(values) : field.hint) && (
                <p className="text-[11px] leading-snug text-[var(--text-2)] normal-case tracking-normal">{field.hintFor ? field.hintFor(values) : field.hint}</p>
              )}
            </div>
          ))}
          {error && values === submitted && (
            <p className="text-[12px] text-[var(--negative)] font-medium">{error}</p>
          )}
          </form>
        </div>
    </ModalShell>
  );
}
