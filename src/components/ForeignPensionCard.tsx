import { useState } from 'react';
import { Globe, Pencil, PlusCircle, Trash2 } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import {
  FOREIGN_PENSION_DEFAULTS, FOREIGN_PENSION_RANGES, MAX_FOREIGN_PENSIONS, foreignAmountPath, isNotPension, payoutPeriodOver,
  type ForeignPension, type ForeignPensionTax,
} from '../lib/foreignPension';
import { parseLocaleNumber } from '../lib/validators';
import { intlLocale } from '../i18n/locale';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import ConfirmModal from './ConfirmModal';
import EditModal, { type ModalField } from './EditModal';

type Values = Record<string, string>;

// Pension from abroad: the rows with add, edit and delete. Without a row only
// the add button shows, so the page is as before for everyone else.
export default function ForeignPensionCard({ rows, readOnly }: { rows: ForeignPension[]; readOnly: boolean }) {
  const { t, lang, region, pension, updatePension, markTouched, formatCurrency } = useFinance();
  const f = t.foreignPension;
  const [editing, setEditing] = useState<ForeignPension | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ForeignPension | null>(null);
  const [error, setError] = useState('');

  if (rows.length === 0 && readOnly) return null;

  const row = editing === 'new' ? null : editing;
  const isAccount = (v: Values) => v.kind === 'account';
  // In Norway an account the user controls is taxed as an investment account, not as pension.
  const ownAccount = (v: Values) => region === 'no' && isAccount(v) && (v.tax === 'free' || v.inWealthTax === 'true');
  const text = (n: number | undefined) => (n === undefined ? '' : String(n));
  const range = ([min, max]: readonly [number, number]) => `${min}–${max}`;
  const fields: ModalField[] = [
    { key: 'kind', label: f.kind, type: 'select', value: row?.kind ?? 'account', options: [{ value: 'account', label: f.kindAccount }, { value: 'income', label: f.kindIncome }], hintFor: v => (isAccount(v) ? f.kindAccountHint : f.kindIncomeHint) },
    { key: 'name', label: f.name, type: 'text', value: row?.name ?? '', placeholder: f.namePlaceholder },
    { key: 'country', label: f.country, type: 'text', value: row?.country ?? '' },
    { key: 'amount', label: f.amount, type: 'number', value: text(row?.amount), hintFor: v => (isAccount(v) ? f.balanceHint : f.incomeHint) },
    { key: 'per', label: f.per, type: 'select', value: row?.per ?? 'month', options: [{ value: 'month', label: f.perMonth }, { value: 'year', label: f.perYear }], showWhen: v => !isAccount(v) },
    { key: 'startAge', label: f.startAge, type: 'number', value: text(row?.startAge ?? FOREIGN_PENSION_DEFAULTS.startAge), hint: range(FOREIGN_PENSION_RANGES.startAge) },
    { key: 'growthRate', label: f.growthRate, type: 'number', value: text(row?.growthRate ?? FOREIGN_PENSION_DEFAULTS.growthRate), hintFor: v => (ownAccount(v) ? `${range(FOREIGN_PENSION_RANGES.growthRate)}. ${f.growthAfterTaxHint}` : range(FOREIGN_PENSION_RANGES.growthRate)), showWhen: isAccount },
    { key: 'payoutYears', label: f.payoutYears, type: 'number', value: text(row?.payoutYears ?? FOREIGN_PENSION_DEFAULTS.payoutYears), hint: range(FOREIGN_PENSION_RANGES.payoutYears), showWhen: isAccount },
    {
      key: 'tax', label: f.tax, type: 'select', value: row?.tax ?? 'pension',
      optionsFor: v => [{ value: 'pension', label: f.taxPension }, { value: 'free', label: isAccount(v) && region === 'no' ? f.taxFreeAccount : f.taxFree }, { value: 'percent', label: f.taxPercent }],
      hintFor: v => (region !== 'no' ? f.taxHint
        : v.tax === 'percent' ? (isAccount(v) && v.inWealthTax === 'true' ? f.taxHintPercentOwn : f.taxHintPercent)
          : isAccount(v) ? (v.tax === 'free' ? f.taxHintAccountFree : f.taxHintAccount)
            : v.tax === 'free' ? f.taxHintFree : f.taxHint),
    },
    { key: 'taxPct', label: f.taxPct, type: 'number', value: text(row?.taxPct), hint: range(FOREIGN_PENSION_RANGES.taxPct), showWhen: v => v.tax === 'percent' },
    ...(region === 'no' ? [{ key: 'inWealthTax', label: f.inWealthTax, type: 'checkbox' as const, value: String(row?.inWealthTax === true), hintFor: (v: Values) => (v.tax === 'percent' ? `${f.inWealthTaxHint} ${f.inWealthTaxPercentHint}` : f.inWealthTaxHint), showWhen: isAccount }] : []),
    { key: 'currency', label: f.currency, type: 'text', value: row?.currency ?? '', placeholder: 'USD', hint: f.currencyHint },
    { key: 'foreignAmount', label: f.foreignAmount, type: 'number', value: text(row?.foreignAmount) },
  ];

  const save = (dialog: Values, changed: (key: string) => boolean) => {
    // The list as it is now: another client can have changed it while the dialog was open.
    const list = pension.foreignPensions ?? [];
    const live = row && list.find(r => r.id === row.id);
    // A row deleted meanwhile stays deleted.
    if (row && !live) { setError(f.rowGone); return; }
    // A field the user left alone keeps the live value.
    const v = { ...dialog };
    for (const key of ['kind', 'name', 'country', 'per', 'tax', 'currency'] as const) {
      if (live && !changed(key)) v[key] = live[key] ?? (key === 'currency' ? '' : v[key]);
    }
    const num = (key: 'amount' | 'startAge' | 'growthRate' | 'payoutYears' | 'taxPct' | 'foreignAmount', [min, max]: readonly [number, number] = [0, Infinity], whole = false): number | null => {
      const kept = changed(key) ? undefined : live?.[key];
      if (kept !== undefined) return kept;
      const n = parseLocaleNumber(v[key], lang);
      return Number.isFinite(n) && n >= min && n <= max && (!whole || Number.isInteger(n)) ? n : null;
    };
    const account = isAccount(v);
    const tax = v.tax as ForeignPensionTax;
    const amount = num('amount');
    const startAge = num('startAge', FOREIGN_PENSION_RANGES.startAge, true);
    const growthRate = account ? num('growthRate', FOREIGN_PENSION_RANGES.growthRate) : 0;
    const payoutYears = account ? num('payoutYears', FOREIGN_PENSION_RANGES.payoutYears, true) : 0;
    const taxPct = tax === 'percent' ? num('taxPct', FOREIGN_PENSION_RANGES.taxPct) : 0;
    const foreignAmount = live && !changed('foreignAmount') ? live.foreignAmount : v.foreignAmount.trim() ? num('foreignAmount') : undefined;
    const name = v.name.trim();
    const country = v.country.trim();
    const bad = !name ? f.name : !country ? f.country : amount === null ? f.amount : startAge === null ? f.startAge
      : growthRate === null ? f.growthRate : payoutYears === null ? f.payoutYears : taxPct === null ? f.taxPct
        : foreignAmount === null ? f.foreignAmount : null;
    if (bad !== null || amount === null || startAge === null || growthRate === null || payoutYears === null || taxPct === null || foreignAmount === null) {
      setError(f.checkField.replace('{field}', () => bad ?? ''));
      return;
    }
    const currency = v.currency.trim();
    // The checkbox is hidden outside Norway: keep what is stored there.
    const inWealthTax = live && (region !== 'no' || !changed('inWealthTax')) ? live.inWealthTax === true : v.inWealthTax === 'true';
    const next: ForeignPension = {
      id: live?.id ?? crypto.randomUUID(), name, country, kind: account ? 'account' : 'income', amount, startAge, tax,
      ...(account ? { growthRate, payoutYears, ...(inWealthTax ? { inWealthTax } : {}) } : { per: v.per === 'year' ? 'year' : 'month' }),
      ...(tax === 'percent' ? { taxPct } : {}),
      ...(currency ? { currency } : {}),
      ...(foreignAmount !== undefined ? { foreignAmount } : {}),
    };
    updatePension('foreignPensions', live ? list.map(r => (r.id === next.id ? next : r)) : [...list, next]);
    if (account && amount !== live?.amount) markTouched(foreignAmountPath(next.id));
    setEditing(null);
  };

  const remove = (id: string) => {
    const left = (pension.foreignPensions ?? []).filter(r => r.id !== id);
    updatePension('foreignPensions', left.length > 0 ? left : undefined);
    setDeleting(null);
  };

  const number = (n: number) => new Intl.NumberFormat(intlLocale(lang)).format(n);
  const detail = (r: ForeignPension) => [
    r.country,
    f.fromAge.replace('{age}', String(r.startAge)),
    r.kind === 'account' ? f.overYears.replace('{years}', String(r.payoutYears)) : f.lifelong,
    r.tax === 'percent' ? f.taxPctShort.replace('{pct}', number(r.taxPct ?? 0)) : r.tax === 'free' ? (r.kind === 'account' && region === 'no' ? f.taxFreeAccount : f.taxFree) : f.taxPension,
    ...(r.inWealthTax && region === 'no' ? [f.inWealthTaxShort] : []),
    ...(r.foreignAmount !== undefined || r.currency ? [[r.currency, r.foreignAmount !== undefined ? number(r.foreignAmount) : ''].filter(Boolean).join(' ')] : []),
  ].join(' · ');

  const add = !readOnly && rows.length < MAX_FOREIGN_PENSIONS && (
    <Button size="sm" variant="ghost" leadingIcon={<PlusCircle size={14} />} onClick={() => { setError(''); setEditing('new'); }}>
      {f.add}
    </Button>
  );

  return (
    <>
      {rows.length === 0 ? <div>{add}</div> : (
        <Card padding="lg">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2">
              <Globe size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
              <SectionLabel as="h2">{f.title}</SectionLabel>
            </div>
            {add}
          </div>
          <ul>
            {rows.map(r => (
              <li key={r.id} className="py-3 border-b border-[var(--border)] last:border-0 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1 basis-[220px]">
                  <div className="text-[13px] font-medium [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>{r.name}</div>
                  <div className="text-[11.5px] mt-0.5 leading-relaxed [overflow-wrap:anywhere]" style={{ color: 'var(--text-3)' }}>{detail(r)}</div>
                  {!readOnly && payoutPeriodOver(r, pension.birthYear, new Date().getFullYear()) && (
                    <div className="text-[11.5px] mt-0.5 leading-relaxed" style={{ color: 'var(--warning)' }}>{f.periodOver}</div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[13px] font-mono whitespace-nowrap" style={{ color: 'var(--text-1)' }}>
                    {formatCurrency(r.amount)}{r.kind === 'income' ? (r.per === 'month' ? f.perMonthUnit : f.perYearUnit) : ''}
                  </span>
                  {!readOnly && (
                    <>
                      <button type="button" aria-label={`${t.edit}: ${r.name}`} onClick={() => { setError(''); setEditing(r); }} className="p-2 rounded-[4px] text-[var(--text-2)] hover:text-[var(--text-1)] transition-colors"><Pencil size={13} /></button>
                      <button type="button" aria-label={`${t.delete}: ${r.name}`} onClick={() => setDeleting(r)} className="p-2 rounded-[4px] text-[var(--text-2)] hover:text-[var(--negative)] transition-colors"><Trash2 size={13} /></button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px]" style={{ color: 'var(--text-3)' }}>{f.note}{region === 'no' && rows.some(r => r.tax !== 'pension' && !isNotPension(r)) ? ` ${f.noteTrygd}` : ''}</p>
        </Card>
      )}
      {editing && (
        <EditModal title={row ? row.name : f.add} fields={fields} error={error} onSave={save} onCancel={() => setEditing(null)} />
      )}
      {deleting && (
        <ConfirmModal
          title={t.confirmDelete}
          message={f.confirmDelete.replace('{name}', () => deleting.name)}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={() => remove(deleting.id)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  );
}
