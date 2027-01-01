import { useMemo, useRef, useState } from 'react';
import { BONUS_TYPE_ORDER, bonusTypeLabels } from './bonusTypeLabels';
import { TrendingUp } from 'lucide-react';
import { ModalShell } from './ui/ModalShell';
import { MonthPicker } from './ui/MonthPicker';
import { normalizeMonthOrDay } from '../lib/dateInput';
import {
  useFinance,
  type SalaryEntry, type SalaryChangeType,
  type BonusEntry, type BonusType,
  type OvertimeEntry, type HoursSnapshot, type BilledHoursEntry,
} from '../context/FinanceContext';
import { computeNewGross, givesHolidayPay, priorSalaryForJob, type SalaryEntryMode } from '../lib/salary';
import { billingByMonth, commissionOf } from '../lib/billing';
import { isValidYearMonth, isValidYearMonthDay, isNonNegativeNumber, parseLocaleNumber } from '../lib/validators';

const inputBase =
  'w-full bg-[var(--bg-raised)] border border-[var(--border)] rounded-[6px] px-4 py-3 text-[14px] text-[var(--text-1)] focus:outline-none focus:ring-2 focus:ring-[var(--positive)]';
const inputMono = `${inputBase} font-mono placeholder:text-[var(--text-2)] placeholder:font-sans`;
const labelClass = 'text-[11px] font-medium text-[var(--text-2)] uppercase tracking-wide';

/** The event kinds selectable from the type grid. */
export type RecordType = 'raise' | 'promotion' | 'adjustment' | 'bonus' | 'commission' | 'overtime' | 'hours' | 'billed';
const SALARY_TYPES: readonly RecordType[] = ['raise', 'promotion', 'adjustment'];

/** When editing, which entity + row we're editing. */
export type RecordEditTarget =
  | { kind: 'salary'; entry: SalaryEntry }
  | { kind: 'bonus'; entry: BonusEntry }
  | { kind: 'overtime'; entry: OvertimeEntry }
  | { kind: 'hours'; entry: HoursSnapshot }
  | { kind: 'billed'; entry: BilledHoursEntry };

type Entity = 'salary' | 'bonus' | 'overtime' | 'hours' | 'billed';
const entityOf = (t: RecordType): Entity =>
  SALARY_TYPES.includes(t) ? 'salary' : t === 'commission' ? 'bonus' : (t as Entity);

interface Props {
  target?: RecordEditTarget;
  initialType?: RecordType;
  onClose: () => void;
  /** Opens the separate "new job" flow (jobs aren't events). */
  onNewJob?: () => void;
}

/**
 * Type-first "record event" dialog. Pick an event kind from the grid (or edit
 * an existing one) and the relevant fields appear. Salary changes support the
 * +% / +kr / new-total entry with a live computed result; bonus, overtime and
 * hours reuse the same entities and validation as before.
 */
export default function RecordEventModal({ target, initialType, onClose, onNewJob }: Props) {
  const {
    t, lang, region, formatCurrency, formatCurrencyShort, jobs, salaries,
    addSalary, updateSalary,
    addBonus, updateBonus,
    addOvertime, updateOvertime,
    addHoursSnapshot, updateHoursSnapshot,
    billedHours, addBilledHours, updateBilledHours, bonuses, overtime,
  } = useFinance();

  const editing = !!target;
  const defaultJobId = useMemo(() => {
    const current = [...jobs].reverse().find(j => !j.endDate);
    return current?.id ?? jobs[jobs.length - 1]?.id ?? '';
  }, [jobs]);

  // Grid selection (add mode). Editing derives the entity from the target.
  const [selType, setSelType] = useState<RecordType>(() => {
    if (target?.kind === 'salary') return SALARY_TYPES.includes(target.entry.changeType as RecordType) ? (target.entry.changeType as RecordType) : 'raise';
    if (target?.kind === 'bonus' && target.entry.type === 'commission') return 'commission';
    if (target) return target.kind;
    return initialType ?? 'raise';
  });
  const entity: Entity = editing ? target.kind : entityOf(selType);

  const sTarget = target?.kind === 'salary' ? target.entry : undefined;
  const bTarget = target?.kind === 'bonus' ? target.entry : undefined;
  const oTarget = target?.kind === 'overtime' ? target.entry : undefined;
  const hTarget = target?.kind === 'hours' ? target.entry : undefined;
  const blTarget = target?.kind === 'billed' ? target.entry : undefined;

  const [jobId, setJobId] = useState<string>(
    (target ? (target.kind === 'salary' ? target.entry.jobId : target.entry.jobId ?? '') : defaultJobId),
  );
  const [notes, setNotes] = useState(target?.entry.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  // Salary
  const [salaryChangeType, setSalaryChangeType] = useState<SalaryChangeType>(sTarget?.changeType ?? 'raise');
  const [effectiveDate, setEffectiveDate] = useState(sTarget?.effectiveDate ?? '');
  const [salaryMode, setSalaryMode] = useState<SalaryEntryMode>(sTarget ? 'total' : 'percent');
  const [salaryAmount, setSalaryAmount] = useState(sTarget ? String(sTarget.grossAnnual) : '');

  // Bonus
  const [bonusDate, setBonusDate] = useState(bTarget?.date ?? '');
  const [bonusAmount, setBonusAmount] = useState(bTarget ? String(bTarget.amount) : '');
  const [bonusType, setBonusType] = useState<BonusType>(bTarget?.type ?? 'annual');
  // No choice yet: a new commission is ordinary pay and counts, a new bonus does not.
  const [bonusIncludeSet, setBonusInclude] = useState<boolean | null>(bTarget ? !!bTarget.includeInBudget : null);
  const isCommission = entity === 'bonus' && (editing ? bonusType === 'commission' : selType === 'commission');
  const bonusInclude = bonusIncludeSet ?? isCommission;
  // No choice stored = the type's default, so a new type brings its own.
  const [bonusHoliday, setBonusHoliday] = useState<boolean | undefined>(bTarget?.holidayPay);
  const savedBonusType: BonusType = editing ? bonusType : isCommission ? 'commission' : bonusType;
  // Commission worked out from the invoiced amount
  const [fromMonth, setFromMonth] = useState('');
  const [fromPct, setFromPct] = useState<string | null>(null);

  // Overtime
  const [otDate, setOtDate] = useState(oTarget?.date ?? '');
  const [otHours, setOtHours] = useState(oTarget ? String(oTarget.hours) : '');
  const [otAmount, setOtAmount] = useState(oTarget ? String(oTarget.amount) : '');
  const [otOnCall, setOtOnCall] = useState(oTarget?.kind === 'onCall');
  const [otInclude, setOtInclude] = useState(!!oTarget?.includeInBudget);

  // Hours
  const [hoursMonth, setHoursMonth] = useState(hTarget?.periodMonth ?? '');
  const [hoursValue, setHoursValue] = useState(hTarget ? String(hTarget.actualHoursPerWeek) : '37.5');

  // Billed hours: the rate starts at the job's own.
  const [billedMonth, setBilledMonth] = useState(blTarget?.periodMonth ?? '');
  const [billedHoursValue, setBilledHoursValue] = useState(blTarget ? String(blTarget.hours) : '');
  const [billedRateSet, setBilledRate] = useState<string | null>(blTarget ? String(blTarget.rate) : null);
  const selectedJob = jobs.find(j => j.id === jobId);
  const billedRate = billedRateSet ?? (selectedJob?.billingRate != null ? String(selectedJob.billingRate) : '');
  const billedSum = parseLocaleNumber(billedHoursValue, lang) * parseLocaleNumber(billedRate, lang);

  // The job's invoiced months, for a commission that is a share of them.
  const billedMonths = useMemo(
    () => (isCommission ? billingByMonth(billedHours, { salaries, jobs, bonuses, overtime }).filter(m => m.jobId === jobId && m.invoiced > 0) : []),
    [isCommission, billedHours, salaries, jobs, bonuses, overtime, jobId],
  );
  // The picked month, else the newest one up to the payout date.
  const sourceMonth = billedMonths.find(m => m.month === fromMonth)
    ?? billedMonths.find(m => !bonusDate || m.month <= bonusDate.slice(0, 7))
    ?? billedMonths[0];
  const pctText = fromPct ?? (selectedJob?.commissionPct != null ? String(selectedJob.commissionPct) : '');
  const pctValue = parseLocaleNumber(pctText, lang);
  const workedOut = sourceMonth && pctValue > 0 && pctValue <= 100 ? commissionOf(sourceMonth.invoiced, pctValue) : null;

  const typeCards: { type: RecordType; label: string; color: string }[] = [
    { type: 'raise', label: t.salary.changeTypeRaise, color: 'var(--positive)' },
    { type: 'promotion', label: t.salary.changeTypePromotion, color: 'var(--teal)' },
    { type: 'adjustment', label: t.salary.changeTypeAdjustment, color: 'var(--warning)' },
    { type: 'bonus', label: t.salary.bonuses, color: 'var(--teal)' },
    { type: 'commission', label: t.salary.bonusTypeCommission, color: 'var(--brass)' },
    { type: 'overtime', label: t.salary.overtime, color: 'var(--slate)' },
    { type: 'hours', label: t.salary.hoursChange, color: 'var(--chart-6)' },
    { type: 'billed', label: t.salary.billedHours, color: 'var(--accent)' },
  ];

  // ── Salary live result ──────────────────────────────────────────
  const prior = useMemo(
    () => (entity === 'salary' && isValidYearMonth(effectiveDate)
      ? priorSalaryForJob(salaries, jobId, effectiveDate, sTarget?.id)
      : null),
    [entity, salaries, jobId, effectiveDate, sTarget?.id],
  );
  const prevGross = prior ? prior.grossAnnual : null;
  const hasPrev = prevGross != null;
  const effMode: SalaryEntryMode = hasPrev ? salaryMode : 'total';
  const sAmt = parseLocaleNumber(salaryAmount, lang);
  const newGross = salaryAmount.trim() !== '' && Number.isFinite(sAmt)
    ? computeNewGross(effMode, sAmt, prevGross ?? 0) : null;
  const amountLabel = effMode === 'percent' ? t.salary.amountPercent
    : effMode === 'kr' ? t.salary.amountKr : t.salary.amountTotal;

  const bonusLabel = bonusTypeLabels(t.salary);
  const bonusTypes = BONUS_TYPE_ORDER.map((value) => ({ value, label: bonusLabel[value] }));
  // A commission needs its job (holiday pay, OTP). One a payslip stored without a job may stay so.
  const commissionNeedsJob = isCommission && !(bTarget?.type === 'commission' && !bTarget.jobId);
  const jobOptional = entity !== 'salary' && entity !== 'billed' && !commissionNeedsJob;

  // A stored row with the same month, job and amount: likely this one, imported from a payslip.
  const storedTwin = <T extends BonusEntry | OvertimeEntry>(stored: T[], ownId: string | undefined, date: string, amountText: string) => {
    const kr = parseLocaleNumber(amountText, lang);
    return isValidYearMonth(date.slice(0, 7)) && kr > 0
      ? stored.find(r => r.id !== ownId && r.date.startsWith(date.slice(0, 7))
        && Math.abs(r.amount - kr) < 0.005 && (!r.jobId || !jobId || r.jobId === jobId))
      : undefined;
  };
  const duplicateNote = (row: BonusEntry | OvertimeEntry | undefined, type: string) => row && (
    <p role="status" className="text-[11px] leading-snug text-[var(--warning)]">
      {t.salary.bonusDuplicate
        .replace('{type}', type.toLowerCase())
        .replace('{amount}', formatCurrency(row.amount))
        .replace('{month}', row.date.slice(0, 7))}
    </p>
  );
  const duplicate = entity === 'bonus' ? storedTwin(bonuses, bTarget?.id, bonusDate, bonusAmount) : undefined;
  const otDuplicate = entity === 'overtime' ? storedTwin(overtime, oTarget?.id, otDate, otAmount) : undefined;

  const handleSave = () => {
    if (entity === 'salary') {
      const eff = normalizeMonthOrDay(effectiveDate, 'month');
      if (eff === null || !isValidYearMonth(eff)) return setError(t.salaryPage.errInvalidDateMonth);
      if (newGross == null || newGross < 0) return setError(t.salaryPage.errSalaryPositive);
      const payload = {
        jobId,
        effectiveDate: eff,
        grossAnnual: newGross,
        changeType: editing ? salaryChangeType : (selType as SalaryChangeType),
        notes: notes.trim() || undefined,
      };
      if (sTarget) updateSalary(sTarget.id, payload); else addSalary(payload);
    } else if (entity === 'bonus') {
      const bd = normalizeMonthOrDay(bonusDate, 'day');
      if (bd === null || !isValidYearMonthDay(bd)) return setError(t.salaryPage.errInvalidDateDay);
      if (!isNonNegativeNumber(bonusAmount, lang)) return setError(t.salaryPage.errAmountPositive);
      if (commissionNeedsJob && !jobId) return setError(t.salaryPage.errCommissionJob);
      const payload = {
        jobId: jobId || undefined,
        date: bd,
        amount: parseLocaleNumber(bonusAmount, lang),
        type: savedBonusType,
        includeInBudget: bonusInclude || undefined,
        holidayPay: savedBonusType === 'holiday_pay' || bonusHoliday === givesHolidayPay({ type: savedBonusType }) ? undefined : bonusHoliday,
        notes: notes.trim() || undefined,
      };
      if (bTarget) updateBonus(bTarget.id, payload); else addBonus(payload);
    } else if (entity === 'overtime') {
      const od = normalizeMonthOrDay(otDate, 'day');
      if (od === null || !isValidYearMonthDay(od)) return setError(t.salaryPage.errInvalidDateDay);
      // Time on call is not worked time, so its hours may stay empty.
      const hours = otOnCall && otHours.trim() === '' ? '0' : otHours;
      if (!isNonNegativeNumber(hours, lang) || !isNonNegativeNumber(otAmount, lang)) return setError(t.salaryPage.errHoursAmountPositive);
      const payload = {
        jobId: jobId || undefined,
        date: od,
        hours: parseLocaleNumber(hours, lang),
        amount: parseLocaleNumber(otAmount, lang),
        kind: otOnCall ? 'onCall' as const : undefined,
        includeInBudget: otInclude || undefined,
        notes: notes.trim() || undefined,
      };
      if (oTarget) updateOvertime(oTarget.id, payload); else addOvertime(payload);
    } else if (entity === 'billed') {
      const bm = normalizeMonthOrDay(billedMonth, 'month');
      if (bm === null || !isValidYearMonth(bm)) return setError(t.salaryPage.errInvalidMonth);
      if (!isNonNegativeNumber(billedHoursValue, lang) || !isNonNegativeNumber(billedRate, lang)) return setError(t.salaryPage.errBilledHours);
      const payload = {
        jobId,
        periodMonth: bm,
        hours: parseLocaleNumber(billedHoursValue, lang),
        rate: parseLocaleNumber(billedRate, lang),
        notes: notes.trim() || undefined,
      };
      if (blTarget) updateBilledHours(blTarget.id, payload); else addBilledHours(payload);
    } else {
      const hm = normalizeMonthOrDay(hoursMonth, 'month');
      if (hm === null || !isValidYearMonth(hm)) return setError(t.salaryPage.errInvalidMonth);
      if (!isNonNegativeNumber(hoursValue, lang)) return setError(t.salaryPage.errHoursPositiveShort);
      const payload = {
        jobId: jobId || undefined,
        periodMonth: hm,
        actualHoursPerWeek: parseLocaleNumber(hoursValue, lang),
        notes: notes.trim() || undefined,
      };
      if (hTarget) updateHoursSnapshot(hTarget.id, payload); else addHoursSnapshot(payload);
    }
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => { if (e.key === 'Enter') handleSave(); };

  const jobField = (
    <div className="space-y-1.5">
      <label htmlFor="re-job" className={labelClass}>{t.salary.job}</label>
      <select id="re-job" value={jobId} onChange={(e) => setJobId(e.target.value)} className={inputBase}>
        {(jobOptional || !jobId) && <option value="">{t.salary.unassigned}</option>}
        {jobs.map(j => <option key={j.id} value={j.id}>{`${j.employer} — ${j.role}`}</option>)}
      </select>
    </div>
  );

  const toggle = (opts: { value: string; label: string }[], value: string, onChange: (v: string) => void) => (
    <div className="flex rounded-[6px] border border-[var(--border)] overflow-hidden shrink-0">
      {opts.map(o => {
        const active = value === o.value;
        return (
          <button key={o.value} type="button" onClick={() => onChange(o.value)}
            className="px-3 py-2 text-[12px] font-semibold transition-colors"
            style={{ background: active ? 'var(--accent-bg)' : 'transparent', color: active ? 'var(--accent)' : 'var(--text-2)' }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );

  const yesNo = (id: string, label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) => (
    <div className="space-y-1.5" role="group" aria-labelledby={id}>
      <span id={id} className={labelClass}>{label}</span>
      {toggle([{ value: 'no', label: t.salary.includeInBudgetNo }, { value: 'yes', label: t.salary.includeInBudgetYes }],
        value ? 'yes' : 'no', v => onChange(v === 'yes'))}
      {hint && <p className="text-[11px] leading-snug text-[var(--text-2)]">{hint}</p>}
    </div>
  );
  const includeToggle = (value: boolean, onChange: (v: boolean) => void) => yesNo('re-inc', t.salary.includeInBudget, value, onChange);

  return (
    <ModalShell
      title={editing ? typeCards.find(c => c.type === selType)?.label ?? t.salary.recordEvent : t.salary.recordEvent}
      onClose={onClose}
      closeLabel={t.cancel}
      icon={<TrendingUp size={16} className="text-[var(--text-2)]" />}
      panelClassName="sm:min-w-[380px] sm:max-w-sm space-y-5"
      initialFocus={firstRef}
      error={error}
      footer={
        <div className="flex gap-2 pt-1">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-[6px] text-[13px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors">{t.cancel}</button>
          <button onClick={handleSave} className="flex-1 py-2.5 rounded-[6px] text-[13px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-opacity">{t.save}</button>
        </div>
      }
    >
      <div className="space-y-3">
        {/* Type grid (add mode only) */}
        {!editing && (
          <div className="grid grid-cols-3 gap-2">
            {typeCards.map(c => {
              const active = selType === c.type;
              return (
                <button key={c.type} type="button" onClick={() => setSelType(c.type)}
                  className="rounded-[7px] border px-2 py-2.5 text-center text-[11px] font-semibold transition-colors"
                  style={{
                    background: active ? 'var(--accent-bg)' : 'var(--bg-raised)',
                    color: active ? 'var(--accent)' : 'var(--text-2)',
                    borderColor: active ? 'color-mix(in srgb, var(--accent) 35%, transparent)' : 'var(--border)',
                  }}>
                  <span className="block w-[9px] h-[9px] rounded-full mx-auto mb-1.5" style={{ background: c.color }} />
                  {c.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Salary edit: change-type select (grid is hidden when editing) */}
        {editing && entity === 'salary' && (
          <div className="space-y-1.5">
            <label htmlFor="re-ct" className={labelClass}>{t.salary.changeType}</label>
            <select id="re-ct" value={salaryChangeType} onChange={(e) => setSalaryChangeType(e.target.value as SalaryChangeType)} className={inputBase}>
              <option value="initial">{t.salary.changeTypeInitial}</option>
              <option value="raise">{t.salary.changeTypeRaise}</option>
              <option value="promotion">{t.salary.changeTypePromotion}</option>
              <option value="job_change">{t.salary.changeTypeJobChange}</option>
              <option value="adjustment">{t.salary.changeTypeAdjustment}</option>
            </select>
          </div>
        )}

        {/* ── SALARY ── */}
        {entity === 'salary' && (<>
          <div className="space-y-1.5">
            <label htmlFor="re-eff" className={labelClass}>{t.salary.effectiveDate}</label>
            <MonthPicker id="re-eff" inputRef={firstRef} mode="month" value={effectiveDate} placeholder="2024-04"
              onChange={setEffectiveDate} onKeyDown={onKeyDown} />
          </div>
          {jobs.length > 1 && jobField}
          <div className="space-y-1.5">
            <div className={labelClass}>{amountLabel}</div>
            <div className="flex gap-2">
              <div className="flex rounded-[6px] border border-[var(--border)] overflow-hidden shrink-0">
                {([['percent', t.salary.entryModePercent], ['kr', t.salary.entryModeKr], ['total', t.salary.entryModeTotal]] as [SalaryEntryMode, string][]).map(([m, lbl]) => {
                  const disabled = !hasPrev && m !== 'total';
                  const active = effMode === m;
                  return (
                    <button key={m} type="button" disabled={disabled} onClick={() => setSalaryMode(m)}
                      className="px-3 text-[12px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      style={{ background: active ? 'var(--accent-bg)' : 'transparent', color: active ? 'var(--accent)' : 'var(--text-2)' }}>
                      {lbl}
                    </button>
                  );
                })}
              </div>
              <input type="text" inputMode="decimal" value={salaryAmount}
                onChange={(e) => setSalaryAmount(e.target.value)} onKeyDown={onKeyDown}
                className={inputMono} />
            </div>
            {!hasPrev && isValidYearMonth(effectiveDate) && (
              <p className="text-[11px] leading-snug text-[var(--text-2)] normal-case tracking-normal">{t.salary.noPriorSalaryHint}</p>
            )}
          </div>
          {newGross != null && (
            <div className="flex items-baseline justify-between px-4 py-3 rounded-[6px] bg-[var(--bg-raised)] border border-[var(--border)]">
              <span className={labelClass}>{t.salary.computedNewSalary}</span>
              <span className="text-[14px] font-mono font-semibold text-[var(--text-1)]">
                {formatCurrency(newGross)}
                {effMode !== 'total' && hasPrev && (
                  <span className="ml-2 text-[11px] font-normal text-[var(--text-2)]">({t.salary.wasPrefix} {formatCurrency(prevGross)})</span>
                )}
              </span>
            </div>
          )}
        </>)}

        {/* ── BONUS ── */}
        {entity === 'bonus' && (<>
          <div className="space-y-1.5">
            <label htmlFor="re-bd" className={labelClass}>{t.salary.bonusDate}</label>
            <MonthPicker id="re-bd" inputRef={firstRef} mode="day" value={bonusDate} placeholder="2024-06-15"
              onChange={setBonusDate} onKeyDown={onKeyDown} />
          </div>
          {(jobs.length > 1 || (jobs.length === 1 && commissionNeedsJob && !jobId)) && jobField}
          <div className="space-y-1.5">
            <label htmlFor="re-ba" className={labelClass}>{t.salary.bonusAmount}</label>
            <input id="re-ba" type="text" inputMode="decimal" value={bonusAmount} onChange={(e) => setBonusAmount(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
            {duplicateNote(duplicate, duplicate ? bonusLabel[duplicate.type] : '')}
          </div>
          {isCommission && sourceMonth && (
            <div className="space-y-2 px-4 py-3 rounded-[6px] bg-[var(--bg-raised)] border border-[var(--border)]">
              <div className={labelClass}>{t.salary.commissionFromBilled}</div>
              <div className="flex gap-2">
                <div className="space-y-1.5 flex-1 min-w-0">
                  <label htmlFor="re-cm" className={labelClass}>{t.salary.commissionFromMonth}</label>
                  <select id="re-cm" value={sourceMonth.month} onChange={(e) => setFromMonth(e.target.value)} className={inputBase}>
                    {billedMonths.map(m => <option key={m.month} value={m.month}>{`${m.month} · ${formatCurrencyShort(m.invoiced)}`}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5 w-24 shrink-0">
                  <label htmlFor="re-cp" className={labelClass}>{t.salary.commissionPercent}</label>
                  <input id="re-cp" type="text" inputMode="decimal" value={pctText} onChange={(e) => setFromPct(e.target.value)} className={inputMono} />
                </div>
              </div>
              {workedOut !== null && (
                <button type="button" onClick={() => setBonusAmount(String(workedOut))}
                  className="w-full py-2 rounded-[6px] text-[12px] font-semibold border border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--text-3)] transition-colors">
                  {t.salary.commissionUse.replace('{amount}', formatCurrency(workedOut))}
                </button>
              )}
            </div>
          )}
          {(editing || !isCommission) && <div className="space-y-1.5">
            <label htmlFor="re-bt" className={labelClass}>{t.salary.bonusType}</label>
            <select id="re-bt" value={bonusType} onChange={(e) => setBonusType(e.target.value as BonusType)} className={inputBase}>
              {bonusTypes.filter(o => editing || o.value !== 'commission').map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>}
          {isCommission && <p className="text-[11px] leading-snug text-[var(--text-2)]">{t.salary.commissionHint}</p>}
          {includeToggle(bonusInclude, setBonusInclude)}
          {region === 'no' && savedBonusType !== 'holiday_pay' && yesNo('re-hol', t.salary.givesHolidayPay,
            givesHolidayPay({ type: savedBonusType, holidayPay: bonusHoliday }), setBonusHoliday,
            isCommission ? t.salary.commissionHolidayHint : t.salary.bonusHolidayHint)}
        </>)}

        {/* ── OVERTIME ── */}
        {entity === 'overtime' && (<>
          <div className="space-y-1.5">
            <label htmlFor="re-od" className={labelClass}>{t.salary.overtimeDate}</label>
            <MonthPicker id="re-od" inputRef={firstRef} mode="day" value={otDate} placeholder="2024-06-15"
              onChange={setOtDate} onKeyDown={onKeyDown} />
          </div>
          {jobs.length > 1 && jobField}
          <div className="flex gap-2">
            <div className="space-y-1.5 flex-1">
              <label htmlFor="re-oh" className={labelClass}>{t.salary.overtimeHours}</label>
              <input id="re-oh" type="text" inputMode="decimal" value={otHours} onChange={(e) => setOtHours(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
            </div>
            <div className="space-y-1.5 flex-1">
              <label htmlFor="re-oa" className={labelClass}>{t.salary.overtimeAmount}</label>
              <input id="re-oa" type="text" inputMode="decimal" value={otAmount} onChange={(e) => setOtAmount(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
            </div>
          </div>
          {duplicateNote(otDuplicate, otDuplicate?.kind === 'onCall' ? t.salary.onCallLabel : t.salary.overtime)}
          {yesNo('re-oc', t.salary.overtimeOnCall, otOnCall, setOtOnCall, t.salary.overtimeOnCallHint)}
          {includeToggle(otInclude, setOtInclude)}
          {region === 'no' && <p className="text-[11px] leading-snug text-[var(--text-2)]">{t.salary.overtimeHolidayHint}</p>}
        </>)}

        {/* ── HOURS ── */}
        {entity === 'hours' && (<>
          <div className="space-y-1.5">
            <label htmlFor="re-hm" className={labelClass}>{t.salary.periodMonth}</label>
            <MonthPicker id="re-hm" inputRef={firstRef} mode="month" value={hoursMonth} placeholder="2024-06"
              onChange={setHoursMonth} onKeyDown={onKeyDown} />
          </div>
          {jobs.length > 1 && jobField}
          <div className="space-y-1.5">
            <label htmlFor="re-ah" className={labelClass}>{t.salary.actualHours}</label>
            <input id="re-ah" type="text" inputMode="decimal" value={hoursValue} onChange={(e) => setHoursValue(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
          </div>
        </>)}

        {/* ── BILLED HOURS ── */}
        {entity === 'billed' && (<>
          <div className="space-y-1.5">
            <label htmlFor="re-blm" className={labelClass}>{t.salary.billedMonth}</label>
            <MonthPicker id="re-blm" inputRef={firstRef} mode="month" value={billedMonth} placeholder="2024-06"
              onChange={setBilledMonth} onKeyDown={onKeyDown} />
          </div>
          {jobs.length > 1 && jobField}
          <div className="flex gap-2">
            <div className="space-y-1.5 flex-1">
              <label htmlFor="re-blh" className={labelClass}>{t.salary.overtimeHours}</label>
              <input id="re-blh" type="text" inputMode="decimal" value={billedHoursValue} onChange={(e) => setBilledHoursValue(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
            </div>
            <div className="space-y-1.5 flex-1">
              <label htmlFor="re-blr" className={labelClass}>{t.salary.billedRate}</label>
              <input id="re-blr" type="text" inputMode="decimal" value={billedRate} onChange={(e) => setBilledRate(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
            </div>
          </div>
          {Number.isFinite(billedSum) && (
            <div className="flex items-baseline justify-between px-4 py-3 rounded-[6px] bg-[var(--bg-raised)] border border-[var(--border)]">
              <span className={labelClass}>{t.salary.billedSum}</span>
              <span className="text-[14px] font-mono font-semibold text-[var(--text-1)]">{formatCurrency(billedSum)}</span>
            </div>
          )}
        </>)}

        {/* Notes (all types) */}
        <div className="space-y-1.5">
          <label htmlFor="re-notes" className={labelClass}>{t.salary.notes}</label>
          <input id="re-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)} onKeyDown={onKeyDown} className={inputMono} />
        </div>

        {!editing && onNewJob && (
          <button type="button" onClick={() => { onClose(); onNewJob(); }}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-[6px] text-[12px] font-semibold border border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--text-3)] transition-colors">
            ＋ {t.salary.addJob}
          </button>
        )}
      </div>
    </ModalShell>
  );
}
