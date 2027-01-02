import React, { useMemo } from 'react';
import { Calculator, Layers, SlidersHorizontal } from 'lucide-react';
import { usePct } from '../hooks/usePct';
import { useFinance, calcActiveGrossAnnual } from '../context/FinanceContext';
import {
  calcEmployerCost, holidayPayPct, calcBillingRate, calcBillableHours, calcBilledRate, calcFairGross,
  DEFAULT_EMPLOYER_COST_CONFIG, DEFAULT_BILLING_CONFIG, type SolveFor,
} from '../lib/employerCost';
import { Card } from '../components/ui/Card';
import { SectionLabel } from '../components/ui/SectionLabel';
import { RestoreDefaultsButton } from '../components/ui/RestoreDefaultsButton';
import { ProvenanceBadge } from '../components/ui/ProvenanceBadge';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { SummaryTile } from '../components/ui/SummaryTile';
import { FitText } from '../components/ui/FitText';
import { NumberRow } from '../components/ui/NumberRow';
import { DraftNumberInput } from '../components/ui/DraftNumberInput';
import { SliderRow } from '../components/ui/SliderRow';
import { provenanceOf } from '../lib/provenance';
import { currentMonthKey } from '../lib/date';
import { otpContributionCap, otpOnCallLeftOut } from '../lib/pension';
import { taxYearNow } from '../lib/norwegianTax';
import { calcCompany, calculatorInputs, type CompanyContext } from '../lib/company/companyCost';
import { CompanyModelPanel } from '../components/company/CompanyModelPanel';
import { Key } from '../components/company/CompanyBlocks';
import { fill } from '../components/company/companyBlockNav';
import { intlLocale } from '../i18n/locale';

const EmployerCostPage: React.FC = () => {
  const {
    t, lang, region, formatCurrencyShort: formatCurrency, formatCurrency: formatExact,
    salaries, jobs, pension,
    employerCostConfig, updateEmployerCostConfig,
    billingConfig, updateBillingConfig,
    restoreEmployerCostDefaults,
    employerSalaryOverride: salaryOverride, setEmployerSalaryOverride: setSalaryOverride,
    companyModel, setCompanyModel,
    touched,
  } = useFinance();
  const { fmtPct, fmtSignedPct } = usePct();
  const ec = t.employerCost;
  const cm = t.companyModel;
  const isNo = region === 'no';
  const advanced = companyModel.mode === 'advanced';

  // Salary auto-filled from the salary system, with manual override. `today`
  // lives in render scope so the value recomputes if the month rolls over during
  // a long-lived session.
  const today = currentMonthKey();
  // The tax year, read at render and kept in the memo deps so an open tab moves on at New Year.
  const taxYear = taxYearNow();
  const derivedGross = useMemo(
    () => calcActiveGrossAnnual(salaries, jobs, today),
    [salaries, jobs, today],
  );
  const storedGross = salaryOverride ?? derivedGross;
  const isAuto = salaryOverride === null;
  // On-call the pension plan leaves out. Only the salary page knows that part of the gross.
  const otpLeftOut = useMemo(
    () => (isAuto ? otpOnCallLeftOut(salaries, jobs, pension, today) : 0),
    [isAuto, salaries, jobs, pension, today],
  );
  const storedRate = billingConfig.billedHourly ?? 0;
  const otpPct = pension.otpEmployerPct;

  const { solveFor } = billingConfig;

  // Avansert: the company model. Your salary always comes from the salary page
  // (or its override here); hours from the calendar; no flat overhead.
  const companyCtx = useMemo<CompanyContext>(() => ({
    year: taxYear,
    hoursPerDay: billingConfig.hoursPerDay,
    ownGross: storedGross,
    ownOtpLeftOut: otpLeftOut,
    otpPct,
    costConfig: employerCostConfig,
    holidayPayInSalary: isNo,
    otpCap: isNo,
  }), [taxYear, billingConfig.hoursPerDay, storedGross, otpLeftOut, otpPct, employerCostConfig, isNo]);
  const company = useMemo(() => calcCompany(companyModel, companyCtx), [companyModel, companyCtx]);

  // The calculator runs on the simple settings in Enkel (unchanged), and on the
  // real cost and the model's billable hours in Avansert (see calculatorInputs).
  const { costConfig: calcCostConfig, billing: calcBilling, shareClamped } =
    calculatorInputs(advanced, employerCostConfig, billingConfig, company);

  const hours = calcBillableHours(calcBilling);
  const gross = solveFor === 'salary'
    ? calcFairGross(storedRate, hours, otpPct, calcCostConfig, billingConfig.targetMarginPct, isNo, taxYear, isNo, otpLeftOut)
    : storedGross;
  const cost = calcEmployerCost(gross, otpPct, calcCostConfig, isNo, taxYear, isNo, otpLeftOut);
  const billing = calcBillingRate(cost.totalEmployerCost, calcBilling);
  const rate = solveFor === 'rate' ? billing.targetHourly : storedRate;
  const result = calcBilledRate(rate, hours, cost.totalEmployerCost);
  const margin = solveFor === 'margin' ? result.marginPct : billingConfig.targetMarginPct;
  const dailyRate = rate * Math.max(0, billingConfig.hoursPerDay);
  const markupPct = billing.breakEvenHourly > 0 ? (rate / billing.breakEvenHourly - 1) * 100 : 0;
  // From the margin angle, also say what a fair salary would be at the target margin.
  const fairGross = solveFor === 'margin'
    ? calcFairGross(rate, hours, otpPct, calcCostConfig, billingConfig.targetMarginPct, isNo, taxYear, isNo, otpLeftOut)
    : null;

  // Freeze the value that was being solved for into stored state, so switching
  // what to solve for doesn't make the numbers jump (beyond rounding). Enkel
  // only: in Avansert the solved value comes from the company model, and
  // Avansert never writes the simple settings.
  const changeSolveFor = (next: SolveFor) => {
    if (advanced) { updateBillingConfig('solveFor', next); return; }
    // A frozen value is calculated, not the user's: it is not stamped as touched.
    if (solveFor === 'rate') updateBillingConfig('billedHourly', Math.round(rate), false);
    if (solveFor === 'salary') setSalaryOverride(Math.round(gross));
    if (solveFor === 'margin') updateBillingConfig('targetMarginPct', Math.min(95, Math.max(0, Math.round(margin * 10) / 10)), false);
    updateBillingConfig('solveFor', next);
  };

  const feriepengerLabel = isNo ? ec.feriepenger : ec.benefitsLeave;
  const pensionLabel = isNo ? ec.employerPension : ec.employerPensionGeneric;
  const payrollLabel = isNo ? ec.payrollTax : ec.payrollTaxGeneric;
  // Above 12G the OTP % no longer applies to the whole salary, so say so next to the amount.
  const pensionSub = isNo && cost.gross - otpLeftOut > otpContributionCap(taxYear)
    ? ec.employerPensionCapped.replace('{pct}', fmtPct(otpPct))
    : otpLeftOut > 0 ? ec.employerPensionNoOnCall.replace('{pct}', fmtPct(otpPct)) : fmtPct(otpPct);

  const calculator = (
    <>
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
            {/* In Avansert the folded summary above already carries the title. */}
            {!advanced && (
              <div className="flex items-center gap-2">
                <Calculator size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
                <SectionLabel as="h2">{ec.calcTitle}</SectionLabel>
              </div>
            )}
            <div className={`flex items-center gap-2${advanced ? ' ml-auto' : ''}`}>
              <span className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{ec.solveFor}</span>
              <SegmentedControl<SolveFor>
                ariaLabel={ec.solveFor}
                value={solveFor}
                onChange={changeSolveFor}
                items={[
                  { value: 'rate', label: ec.solveRate },
                  { value: 'salary', label: ec.solveSalary },
                  { value: 'margin', label: ec.solveMargin },
                ]}
              />
            </div>
          </div>
          <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{ec.calcSubtitle}</p>

          <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-5">
            {solveFor === 'salary' ? (
              <SolvedField label={ec.grossSalary} value={formatCurrency(gross)} badge={ec.calculated} />
            ) : (
              <div>
                <div className="flex items-baseline justify-between mb-2">
                  <label htmlFor="calc-gross" className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>
                    {ec.grossSalary}
                  </label>
                  <span
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded"
                    style={{
                      background: isAuto ? 'var(--accent-bg)' : 'var(--surface-5)',
                      color: isAuto ? 'var(--accent)' : 'var(--text-2)',
                    }}
                  >
                    {isAuto ? t.salary.incomeAuto : t.salary.incomeOverride}
                  </span>
                </div>
                {/* Saved on blur or Enter. An empty or unreadable field goes back
                    to the shown salary, and the same salary is not saved again
                    (that would switch auto to manual). */}
                <DraftNumberInput
                  id="calc-gross"
                  value={storedGross}
                  allow={(v) => v >= 0}
                  onCommit={setSalaryOverride}
                  className="w-full h-10 px-3 rounded-[8px] text-[14px] font-mono outline-none border"
                  style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
                />
                {!isAuto && (
                  <button
                    onClick={() => setSalaryOverride(null)}
                    className="mt-2 text-[11px] font-semibold"
                    style={{ color: 'var(--accent)' }}
                  >
                    {t.salary.incomeResetAuto}
                  </button>
                )}
              </div>
            )}

            {solveFor === 'rate' ? (
              <SolvedField label={ec.billedHourly} value={`${formatExact(rate)}/${t.common.hourUnit}`} badge={ec.calculated} />
            ) : (
              <div>
                <div className="flex items-baseline justify-between mb-2">
                  <label htmlFor="calc-rate" className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{ec.billedHourly}</label>
                  <span className="text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>kr/{t.common.hourUnit}</span>
                </div>
                <DraftNumberInput
                  id="calc-rate"
                  value={billingConfig.billedHourly ?? null}
                  placeholder={Math.round(billing.targetHourly).toString()}
                  allow={(v) => v >= 0}
                  onCommit={(v) => updateBillingConfig('billedHourly', v)}
                  onBlank={() => updateBillingConfig('billedHourly', null)}
                  className="w-full h-10 px-3 rounded-[8px] text-[14px] font-mono outline-none border"
                  style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
                />
              </div>
            )}

            {solveFor === 'margin' ? (
              <SolvedField
                label={ec.employerMargin}
                value={fmtPct(margin, 1)}
                badge={ec.calculated}
                color={margin < 0 ? 'var(--negative)' : undefined}
              />
            ) : (
              <SliderRow label={ec.employerMargin} value={billingConfig.targetMarginPct} onChange={(v) => updateBillingConfig('targetMarginPct', v)} min={0} max={95} step={1} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(billingConfig.targetMarginPct, DEFAULT_BILLING_CONFIG.targetMarginPct, 'billingConfig.targetMarginPct' in touched)} />} />
            )}
          </div>

          <div className="mt-6 grid grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4">
            <StatBlock label={ec.annualRevenue} value={formatCurrency(result.annualRevenue)} />
            <StatBlock
              label={ec.employerProfit}
              value={formatCurrency(result.employerProfit)}
              sub={`${formatExact(result.profitPerHour)} ${ec.perHour}`}
              color={result.employerProfit < 0 ? 'var(--negative)' : 'var(--warning)'}
            />
            <StatBlock label={ec.dailyRate} value={`${formatExact(dailyRate)}/${t.employerCostPage.dayAbbr}`} />
            <StatBlock label={ec.billableHours} value={`${Math.round(hours).toLocaleString(intlLocale(lang))} t`} />
            <StatBlock label={ec.breakEven} value={`${formatExact(billing.breakEvenHourly)}/${t.common.hourUnit}`} />
            <StatBlock label={ec.markupOnCost} value={fmtSignedPct(markupPct, 0)} />
          </div>

          {fairGross != null && (
            <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4 items-end rounded-[8px] px-4 py-4" style={{ background: 'var(--surface-2)' }}>
              <div>
                <div className="text-[10px] font-medium uppercase tracking-[0.1em]" style={{ color: 'var(--text-3)' }}>
                  {ec.fairSalary} · {ec.fairSalarySub.replace('{margin}', fmtPct(billingConfig.targetMarginPct))}
                </div>
                <div className="text-[20px] font-semibold font-mono tabular-nums mt-1" style={{ color: 'var(--positive)' }}>{formatCurrency(fairGross)}</div>
                <div className="text-[11px] font-mono mt-0.5" style={{ color: 'var(--text-3)' }}>
                  {fairGross - gross >= 0 ? '+' : '−'}{formatCurrency(Math.abs(fairGross - gross))} {ec.vsYourSalary}
                </div>
              </div>
              <SliderRow label={ec.fairMargin} value={billingConfig.targetMarginPct} onChange={(v) => updateBillingConfig('targetMarginPct', v)} min={0} max={95} step={1} suffix="%" />
            </div>
          )}

          <p className="mt-5 text-[11px]" style={{ color: 'var(--text-3)' }}>{ec.fairSalaryHint}</p>
          {shareClamped && <p className="mt-2 text-[11px]" style={{ color: 'var(--warning)' }}>{cm.shareClampedHint}</p>}
    </>
  );

  return (
    <div className="space-y-6 md:space-y-7">
      {/* Hero header, with the Enkel / Avansert switch on the right */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <header className="max-w-4xl">
          <div className="text-[12px] uppercase tracking-[0.16em] font-semibold mb-3" style={{ color: 'var(--accent)' }}>
            {ec.heroLabel}
          </div>
          <h1 className="font-serif text-4xl md:text-6xl font-medium leading-[1.05] tracking-[-0.01em]">
            {advanced ? cm.heroBefore : t.employerCostPage.heroBefore}
            <em className="font-serif italic" style={{ color: 'var(--brass)' }}>{advanced ? cm.heroEmphasis : t.employerCostPage.heroEmphasis}</em>
            {advanced ? cm.heroAfter : t.employerCostPage.heroAfter}
          </h1>
          <p className="mt-3 text-[15px] leading-[1.55] max-w-2xl" style={{ color: 'var(--text-2)' }}>
            {advanced ? cm.subtitle : ec.subtitle}
          </p>
        </header>
        <SegmentedControl<'simple' | 'advanced'>
          ariaLabel={cm.mode}
          value={companyModel.mode}
          onChange={(mode) => setCompanyModel((m) => ({ ...m, mode }))}
          items={[
            { value: 'simple', label: cm.modeSimple },
            { value: 'advanced', label: cm.modeAdvanced },
          ]}
        />
      </div>

      {advanced && (
        <CompanyModelPanel
          model={companyModel}
          setModel={setCompanyModel}
          ctx={companyCtx}
          result={company}
          calculator={calculator}
          calculatorSummary={fill(cm.calcSum, { pct: <Key>{margin.toLocaleString(intlLocale(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</Key> })}
        />
      )}

      {/* Summary tiles */}
      {!advanced && <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
        <SummaryTile label={ec.grossSalary} value={formatCurrency(cost.gross)} />
        <SummaryTile label={ec.totalCost} value={formatCurrency(cost.totalEmployerCost)} color="var(--violet)" />
        <SummaryTile
          label={ec.loading}
          value={`+${fmtPct(cost.loadingPct, 1)}`}
          sub={`${formatCurrency(cost.totalEmployerCost - cost.gross)} ${t.employerCostPage.overSalary}`}
          color="var(--warning)"
        />
        <SummaryTile
          label={ec.billedHourly}
          value={`${formatExact(rate)}/${t.common.hourUnit}`}
          sub={`${formatExact(dailyRate)}/${t.employerCostPage.dayAbbr}`}
          color="var(--positive)"
        />
      </div>}

      {/* Calculator: salary ↔ rate ↔ margin. In Avansert it is the last numbered block of the company panel. */}
      {!advanced && <Card padding="lg">{calculator}</Card>}

      {!advanced && <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
        {/* Assumptions */}
        <Card padding="lg">
          <div className="flex items-center justify-between gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2">
              <SlidersHorizontal size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
              <SectionLabel as="h2">{ec.assumptions}</SectionLabel>
            </div>
            <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={restoreEmployerCostDefaults} />
          </div>
          <div className="mt-5 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
              <SliderRow label={feriepengerLabel} value={employerCostConfig.feriepengesatsPct} onChange={(v) => updateEmployerCostConfig('feriepengesatsPct', v)} min={0} max={16} step={0.1} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(employerCostConfig.feriepengesatsPct, DEFAULT_EMPLOYER_COST_CONFIG.feriepengesatsPct, 'employerCostConfig.feriepengesatsPct' in touched)} />} />
              <SliderRow label={payrollLabel} value={employerCostConfig.payrollTaxPct} onChange={(v) => updateEmployerCostConfig('payrollTaxPct', v)} min={0} max={20} step={0.1} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(employerCostConfig.payrollTaxPct, DEFAULT_EMPLOYER_COST_CONFIG.payrollTaxPct, 'employerCostConfig.payrollTaxPct' in touched)} />} />
              <NumberRow label={ec.overheadFlat} value={employerCostConfig.overheadAnnual} onCommit={(v) => updateEmployerCostConfig('overheadAnnual', Math.max(0, v))} suffix={t.common.krPerYear} badge={<ProvenanceBadge kind={provenanceOf(employerCostConfig.overheadAnnual, DEFAULT_EMPLOYER_COST_CONFIG.overheadAnnual, 'employerCostConfig.overheadAnnual' in touched)} />} />
              <SliderRow label={ec.overheadPct} value={employerCostConfig.overheadPct} onChange={(v) => updateEmployerCostConfig('overheadPct', v)} min={0} max={50} step={1} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(employerCostConfig.overheadPct, DEFAULT_EMPLOYER_COST_CONFIG.overheadPct, 'employerCostConfig.overheadPct' in touched)} />} />
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{ec.overheadHint}</p>

            <div className="flex items-baseline justify-between rounded-[8px] px-3 py-2.5" style={{ background: 'var(--surface-2)' }}>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{pensionLabel}</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-3)' }}>{ec.employerPensionHint}</div>
              </div>
              <span className="text-[18px] font-semibold tabular-nums">{otpPct.toLocaleString(intlLocale(lang))}<span className="text-[12px] ml-1" style={{ color: 'var(--text-3)' }}>%</span></span>
            </div>

            <div className="pt-5 border-t grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5" style={{ borderColor: 'var(--border)' }}>
              <NumberRow label={ec.workHoursPerYear} value={billingConfig.workHoursPerYear} onCommit={(v) => updateBillingConfig('workHoursPerYear', Math.max(0, v))} suffix={t.common.hoursPerYearUnit} badge={<ProvenanceBadge kind={provenanceOf(billingConfig.workHoursPerYear, DEFAULT_BILLING_CONFIG.workHoursPerYear, 'billingConfig.workHoursPerYear' in touched)} />} />
              <SliderRow label={ec.utilization} value={billingConfig.utilizationPct} onChange={(v) => updateBillingConfig('utilizationPct', v)} min={0} max={100} step={1} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(billingConfig.utilizationPct, DEFAULT_BILLING_CONFIG.utilizationPct, 'billingConfig.utilizationPct' in touched)} />} />
              <div>
                <div className="flex items-baseline justify-between mb-2">
                  <label htmlFor="billable-override" className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{ec.billableOverride}</label>
                  <span className="text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{t.common.hoursPerYearUnit}</span>
                </div>
                <DraftNumberInput
                  id="billable-override"
                  value={billingConfig.billableHoursOverride ?? null}
                  placeholder={hours ? Math.round(hours).toString() : ec.billableOverridePlaceholder}
                  allow={(v) => v > 0}
                  onCommit={(v) => updateBillingConfig('billableHoursOverride', v)}
                  onBlank={() => updateBillingConfig('billableHoursOverride', null)}
                  className="w-full h-10 px-3 rounded-[8px] text-[14px] font-mono outline-none border"
                  style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
                />
              </div>
              <NumberRow label={ec.hoursPerDay} value={billingConfig.hoursPerDay} onCommit={(v) => updateBillingConfig('hoursPerDay', Math.max(0, v))} suffix={t.common.hourUnit} badge={<ProvenanceBadge kind={provenanceOf(billingConfig.hoursPerDay, DEFAULT_BILLING_CONFIG.hoursPerDay, 'billingConfig.hoursPerDay' in touched)} />} />
            </div>
          </div>
        </Card>

        {/* Cost breakdown */}
        <Card padding="lg">
          <div className="flex items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
            <Layers size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
            <SectionLabel as="h2">{ec.costBreakdown}</SectionLabel>
          </div>
          <div className="mt-4">
            <BreakdownRow label={ec.gross} value={formatCurrency(cost.gross)} />
            <BreakdownRow
              label={isNo ? ec.feriepengerAboveSalary : feriepengerLabel}
              value={`+ ${formatCurrency(cost.feriepenger)}`}
              sub={fmtPct(holidayPayPct(employerCostConfig.feriepengesatsPct, isNo))}
            />
            <BreakdownRow label={pensionLabel} value={`+ ${formatCurrency(cost.employerPension)}`} sub={pensionSub} />
            <BreakdownRow label={ec.payrollTaxBase} value={formatCurrency(cost.payrollTaxBase)} muted />
            <BreakdownRow label={payrollLabel} value={`+ ${formatCurrency(cost.payrollTax)}`} sub={fmtPct(employerCostConfig.payrollTaxPct)} />
            <BreakdownRow label={ec.overheadFlat.replace(' (kr/år)', '').replace(' (kr/yr)', '')} value={`+ ${formatCurrency(cost.overhead)}`} />
            <BreakdownRow label={ec.total} value={formatCurrency(cost.totalEmployerCost)} emphasis />
          </div>
          <p className="mt-5 text-[11px]" style={{ color: 'var(--text-3)' }}>{ec.caveat}</p>
        </Card>
      </div>}
    </div>
  );
};

// ─── Helpers ──────────────────────────────────────────────────────────

function StatBlock({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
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

function SolvedField({ label, value, badge, color }: { label: string; value: string; badge: string; color?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between mb-2 gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{label}</span>
        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded" style={{ background: 'var(--accent-bg)', color: 'var(--accent)' }}>{badge}</span>
      </div>
      <div className="h-10 px-3 flex items-center rounded-[8px] border text-[16px] font-semibold font-mono tabular-nums" style={{ borderColor: 'var(--accent)', color: color ?? 'var(--text-1)' }} aria-live="polite">
        {value}
      </div>
    </div>
  );
}

function BreakdownRow({ label, value, sub, muted, emphasis }: { label: string; value: string; sub?: string; muted?: boolean; emphasis?: boolean }) {
  return (
    <div className="flex items-baseline justify-between py-2.5 border-t first:border-t-0" style={{ borderColor: 'var(--border)' }}>
      <span className={emphasis ? 'text-[13px] font-semibold' : 'text-[13px]'} style={{ color: muted ? 'var(--text-3)' : 'var(--text-2)' }}>
        {label}
        {sub && <span className="ml-1.5 text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{sub}</span>}
      </span>
      <span
        className={`font-mono tabular-nums ${emphasis ? 'text-[16px] font-semibold' : 'text-[13px]'}`}
        style={{ color: emphasis ? 'var(--text-1)' : muted ? 'var(--text-3)' : 'var(--text-1)' }}
      >
        {value}
      </span>
    </div>
  );
}

export default EmployerCostPage;
