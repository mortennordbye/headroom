import React, { useMemo, lazy, Suspense } from 'react';
import {
  Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis,
} from 'recharts';
import { ResponsiveContainer } from '../components/charts/ResponsiveContainer';
import { Briefcase, TrendingUp, Lock, Calculator, Landmark } from 'lucide-react';
import { usePct } from '../hooks/usePct';
import { useFinance, calcActiveGrossAnnual, DEFAULT_PENSION, type Pension } from '../context/FinanceContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { ipsMaxDeduction, rentefradragRatePct, taxYearNow } from '../lib/norwegianTax';
import { budgetTax } from '../lib/netIncome';
import { projectBeholdning, estimateBeholdning, annualFolketrygdPension } from '../lib/folketrygd';
import { estimateAfpGrunnlag, annualAfp } from '../lib/afp';
import { Card } from '../components/ui/Card';
import { SectionLabel } from '../components/ui/SectionLabel';
import { RestoreDefaultsButton } from '../components/ui/RestoreDefaultsButton';
import { ProvenanceBadge } from '../components/ui/ProvenanceBadge';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { SummaryTile } from '../components/ui/SummaryTile';
import { NumberRow } from '../components/ui/NumberRow';
import { SliderRow } from '../components/ui/SliderRow';
import { ToggleRow } from '../components/ui/ToggleRow';
import { provenanceOf } from '../lib/provenance';
import { otpAnnualContribution as otpContribution, otpCountedPay, otpFixedPay, otpPayBasis, otpPotBalance, otpProjectedPensionableIncome, otpSchemeFor, otpYearBase, privatePensionBalance, projectPensionWealth, type OtpBaseScheme } from '../lib/pension';
import { changeOtpScheme, switchAutoPostOn, OTP_RECORD_KEYS } from '../lib/pensionAccrual';
import { latestInflationPct } from '../lib/inflation';
import { retirementIncomeInTodaysKroner, retirementIncomeTax } from '../lib/retirementIncome';
import { foreignAccountsBalance, foreignPayouts, readForeignPensions } from '../lib/foreignPension';
import { currentMonthKey } from '../lib/date';
import { formatAxisInt } from '../lib/format';
import { useBalanceHistory } from '../hooks/useBalanceHistory';
import ChartTooltip from '../components/ChartTooltip';
import ForeignPensionCard from '../components/ForeignPensionCard';
import { CHART, AXIS_PROPS, AXIS_PROPS_Y, GRID_PROPS } from '../lib/chartColors';
import { intlLocale } from '../i18n/locale';

const PensionHistoryChart = lazy(() => import('../components/charts/PensionHistoryChart'));

// One row of the "pension income at withdrawal" breakdown.
const LineRow: React.FC<{ label: string; value: string; strong?: boolean; muted?: boolean; accent?: boolean }> = ({ label, value, strong, muted, accent }) => (
  <div className="flex items-center justify-between gap-3">
    <span style={{ color: muted ? 'var(--text-3)' : 'var(--text-2)', fontWeight: strong ? 600 : 400 }}>{label}</span>
    <span className="font-mono whitespace-nowrap" style={{ color: accent ? 'var(--positive)' : muted ? 'var(--text-3)' : 'var(--text-1)', fontWeight: strong ? 600 : 400 }}>{value}</span>
  </div>
);

// The per-scheme opt-in that keeps a pension balance from going stale: it posts
// that scheme's monthly CONTRIBUTION (never its assumed return) into the stored
// balance. Disabled — with the reason shown — when there is nothing to post yet.
const AutoPostToggle: React.FC<{
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  monthly: number;
  lastPostedMonth?: string;
  blockedReason: string | null;
}> = ({ label, checked, onChange, monthly, lastPostedMonth, blockedReason }) => {
  const { t, formatCurrencyShort: formatCurrency, automationEnabled } = useFinance();
  const pa = t.pensionAutomation;
  const detail = !checked ? undefined
    : !automationEnabled ? pa.masterOff
      : lastPostedMonth ? pa.lastPosted.replace('{month}', lastPostedMonth)
        : pa.neverPosted;
  return (
    <div className="mt-4 pt-4 border-t" style={{ borderColor: 'var(--border)' }}>
      <ToggleRow
        label={label}
        checked={checked}
        onChange={onChange}
        hint={blockedReason ?? pa.perMonth.replace('{amount}', formatCurrency(monthly))}
        detail={detail}
        disabled={!!blockedReason}
      />
    </div>
  );
};

const PensionPage: React.FC = () => {
  const { t, touched, pension: livePension, updatePension, salaries, jobs, bonuses, overtime, formatCurrencyShort: formatCurrency, restorePensionAssumptionDefaults, region, customTaxRatePct, profile, inflation, lang, holidaySurplusFor, fullYearMortgageInterest, bsuTaxCredit } = useFinance();
  const pa = t.pensionAutomation;
  const reduced = useReducedMotion();

  // Time machine: when viewing a past month, render that month's pension snapshot (read-only).
  const hist = useBalanceHistory();
  const { fmtPct } = usePct();
  const pension = hist.snapshot?.pension ?? livePension;

  const currentYear = new Date().getFullYear();
  const hasBirthYear = pension.birthYear > 1900;
  const yearsToRetire = hasBirthYear
    ? Math.max(0, pension.retirementAge - (currentYear - pension.birthYear))
    : 0;

  // Pensionable income: latest salary + on-call. `today` lives in render scope
  // (not inside the memo) so the value recomputes if the month rolls over during
  // a long-lived session.
  const today = currentMonthKey();
  // In history mode, resolve pensionable income at the *viewed* month from the
  // salary/job timeline (salaries are timelined, so this is the correct historical
  // read), not today's salary — closes the live-salary leak (HISTORY_PLAN §5.3c).
  const asOfMonth = hist.isLive ? today : hist.activeKey;
  const pensionableIncome = useMemo(
    () => calcActiveGrossAnnual(salaries, jobs, asOfMonth),
    [salaries, jobs, asOfMonth],
  );

  // OTP base: the fixed pay above (with on-call when the scheme counts it), plus the
  // year's bonuses and overtime the scheme counts (from its job, when one is linked),
  // or last year's pay when the plan uses that. The projection uses a recurring
  // estimate instead (last year's, no signing bonus), and the monthly auto-post
  // moves the fixed part each month.
  const otpPct = pension.otpEmployerPct + pension.otpEmployeePct;
  const asOfYear = Number(asOfMonth.slice(0, 4));
  // A job link that names no current job reads as unset (every job's pay).
  const otpScheme = useMemo(() => otpSchemeFor(pension, jobs), [pension, jobs]);
  const otpCounted = useMemo(() => otpCountedPay(bonuses, overtime, otpScheme), [bonuses, overtime, otpScheme]);
  const otpPay = useMemo(() => ({ salaries, jobs, bonuses, overtime }), [salaries, jobs, bonuses, overtime]);
  const otpYear = useMemo(() => otpYearBase(otpPay, otpScheme, asOfMonth), [otpPay, otpScheme, asOfMonth]);
  // A change to which pay counts applies from the next unposted month on, so
  // the auto-post record is rebased with it (see changeOtpScheme).
  const changeScheme = (patch: OtpBaseScheme) => {
    const next = changeOtpScheme(livePension, patch, otpPayBasis(otpPay, today), bonuses, overtime, jobs, today);
    for (const key of Object.keys(patch) as (keyof OtpBaseScheme)[]) updatePension(key, next[key]);
    for (const key of OTP_RECORD_KEYS) if (next[key] !== livePension[key]) updatePension(key, next[key]);
  };
  const otpAnnualContribution = otpContribution(otpYear.base, otpPct, taxYearNow());
  const otpProjectedContribution = otpContribution(
    otpProjectedPensionableIncome(otpFixedPay(salaries, jobs, otpScheme, asOfMonth), otpCounted, asOfYear), otpPct, taxYearNow());
  const otpFixedMonthly = otpContribution(otpYear.fixed, otpPct, taxYearNow()) / 12;
  const otpNoteParts = [
    ...(pension.otpIncludesOnCall !== false ? [t.pensionPage.otpNoteOnCall] : []),
    ...(pension.otpIncludesBonuses === true ? [t.pensionPage.otpNoteBonuses] : []),
    ...(pension.otpIncludesOvertime === true ? [t.pensionPage.otpNoteOvertime] : []),
  ];
  const otpNoteGross = otpYear.lastYearJobs.used.length > 0 ? t.pensionPage.otpNoteGrossLastYear : t.pensionPage.otpNoteGross;
  const otpNoteBase = otpNoteParts.length > 0
    ? `${otpNoteGross} (${t.pensionPage.otpNoteIncl} ${new Intl.ListFormat(intlLocale(lang), { type: 'conjunction' }).format(otpNoteParts)})`
    : otpNoteGross;
  const otpMissingLastYear = otpYear.lastYearJobs.missing.map(id => jobs.find(j => j.id === id)?.employer || t.pensionPage.otpJobUnknown);
  const ipsAnnualContribution = Math.min(pension.ipsAnnualContribution, ipsMaxDeduction(asOfYear));
  // IPS lowers alminnelig inntekt, taxed at the alminnelig rate in Norway. Under the generic
  // region there's no fixed rate, so the saving is the user's own marginal rate.
  const ipsDeductionRate = region === 'generic' ? (customTaxRatePct ?? 22) / 100 : rentefradragRatePct(asOfYear) / 100;
  const ipsTaxSaving = ipsAnnualContribution * ipsDeductionRate;

  // Year-by-year projection.
  const projection = useMemo(() => projectPensionWealth({
    otpBalance: otpPotBalance(pension),
    ipsBalance: pension.ipsBalance,
    otpAnnualContribution: otpProjectedContribution,
    ipsAnnualContribution,
    otpGrowthRate: pension.otpGrowthRate,
    ipsGrowthRate: pension.ipsGrowthRate,
    yearsToRetire,
    startYear: currentYear,
    foreign: pension,
  }), [pension, yearsToRetire, otpProjectedContribution, ipsAnnualContribution, currentYear]);

  const atRetirement = projection.length > 0 ? projection[projection.length - 1] : null;
  const totalNow = privatePensionBalance(pension);
  const foreignNow = foreignAccountsBalance(pension.foreignPensions);
  const totalAtRetire = atRetirement?.total ?? totalNow;

  // Folketrygd (state pension) — engine in src/lib/folketrygd.ts. Uses the user's
  // NAV pensjonsbeholdning when entered, else a rough estimate from age + income.
  const currentBeholdning = pension.folketrygdBeholdning > 0
    ? pension.folketrygdBeholdning
    : estimateBeholdning({ birthYear: pension.birthYear, currentYear, annualIncome: pensionableIncome });
  const beholdningAtRetire = projectBeholdning(currentBeholdning, pensionableIncome, yearsToRetire, taxYearNow());
  const folketrygd = annualFolketrygdPension({
    beholdning: beholdningAtRetire,
    birthYear: pension.birthYear,
    retirementAge: pension.retirementAge,
    single: pension.folketrygdSingle ?? true,
    year: taxYearNow(),
  });

  // OTP/IPS balances at retirement, annuitized over the payout years; folketrygd
  // is lifelong (delingstall already encodes that).
  const payoutYears = Math.max(1, pension.pensionPayoutYears || DEFAULT_PENSION.pensionPayoutYears);
  // AFP (ny privat) — lifelong, only when the user certifies eligibility.
  const afpAnnual = pension.afpEligible
    ? annualAfp({
        grunnlag: estimateAfpGrunnlag({ birthYear: pension.birthYear, annualIncome: pensionableIncome, year: taxYearNow() }),
        birthYear: pension.birthYear,
        retirementAge: pension.retirementAge,
      })
    : 0;
  // Everything in today's kroner: folketrygd and AFP are estimated at today's G,
  // and the OTP/IPS payouts are discounted by the current CPI rate (as the
  // Forecast page uses) over the years to retirement. Net drawdown taxes the
  // whole stream with the pension-income rules.
  const inflationPct = latestInflationPct(inflation);
  const foreign = foreignPayouts(pension, currentYear, inflationPct);
  const income = retirementIncomeInTodaysKroner({
    folketrygdAnnual: folketrygd.annual,
    afpAnnual,
    otpAnnualPayout: (atRetirement?.otp ?? otpPotBalance(pension)) / payoutYears,
    ipsAnnualPayout: (atRetirement?.ips ?? pension.ipsBalance) / payoutYears,
    yearsToRetire,
    inflationPct,
    foreign,
  });
  const grossPensionAnnual = income.gross;
  const pensionTax = retirementIncomeTax(grossPensionAnnual, foreign, region, customTaxRatePct, taxYearNow());
  const netPensionAnnual = pensionTax.net;
  const netPensionMonthly = netPensionAnnual / 12;

  // Replacement ratio vs current net salary.
  // Holiday pay above salary is part of today's taxed income, as in the budget.
  const holidaySurplus = pensionableIncome > 0 ? holidaySurplusFor(Number(asOfMonth.slice(0, 4))) : 0;
  // Taxed with the viewed month's year and the budget's deductions, with a normal year's mortgage interest.
  const currentNetAnnual = budgetTax(
    { region, customTaxRatePct, ipsAnnualContribution, annualMortgageInterest: fullYearMortgageInterest, bsuCredit: bsuTaxCredit },
    pensionableIncome + holidaySurplus, asOfYear,
  ).netAnnual;
  const replacementPct = currentNetAnnual > 0 ? (netPensionAnnual / currentNetAnnual) * 100 : 0;

  return (
    <>
    <div
      className={`space-y-6 md:space-y-7 ${hist.isLive ? '' : 'pointer-events-none select-none'}`}
      style={{ opacity: hist.isLive ? 1 : 0.92 }}
    >
      {/* Hero header */}
      <header className="max-w-4xl">
        <div className="text-[12px] uppercase tracking-[0.16em] font-semibold mb-3" style={{ color: 'var(--accent)' }}>
          {t.pension}
        </div>
        <h1 className="font-serif text-4xl md:text-6xl font-medium leading-[1.05] tracking-[-0.01em]">
          <>{t.pensionPage.heroBefore}<em className="font-serif italic" style={{ color: 'var(--brass)' }}>{t.pensionPage.heroEm}</em>?</>
        </h1>
        <p className="mt-3 text-[15px] leading-[1.55] max-w-2xl" style={{ color: 'var(--text-2)' }}>
          {t.pensionPage.heroSub}
        </p>
      </header>

      {/* Without a birth year the page can work out nothing, so it asks for it first. */}
      {!hasBirthYear && hist.isLive && (
        <Card padding="lg" glow="accent">
          <p className="text-[14px] mb-4" style={{ color: 'var(--text-1)' }}>{t.pensionPage.birthYearFirst}</p>
          <div className="max-w-[260px]">
            <NumberRow label={t.birthYear} value={pension.birthYear} onCommit={(v) => updatePension('birthYear', v)} suffix="" />
          </div>
        </Card>
      )}

      {/* Summary tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
        <SummaryTile
          label={t.pensionWealth}
          value={formatCurrency(totalNow)}
          sub={`OTP ${formatCurrency(pension.otpBalance)} · IPS ${formatCurrency(pension.ipsBalance)}${(pension.pkbBalance ?? 0) > 0 ? ` · ${t.pkbShort} ${formatCurrency(pension.pkbBalance ?? 0)}` : ''}${foreignNow > 0 ? ` · ${t.foreignPension.short} ${formatCurrency(foreignNow)}` : ''}`}
        />
        <SummaryTile
          label={t.pensionAtRetirement}
          value={hasBirthYear ? formatCurrency(totalAtRetire) : '—'}
          sub={hasBirthYear
            ? `${yearsToRetire} ${t.yearsToRetirement}`
            : ''}
          color="var(--violet)"
        />
        <SummaryTile
          label={t.pensionPage.contributionPerYear}
          value={formatCurrency(otpAnnualContribution + ipsAnnualContribution)}
          sub={`OTP ${formatCurrency(otpAnnualContribution)} · IPS ${formatCurrency(ipsAnnualContribution)}`}
        />
        <SummaryTile
          label={t.pensionPage.estMonthlyPension}
          value={hasBirthYear ? formatCurrency(netPensionMonthly) : '—'}
          sub={hasBirthYear ? t.pensionPage.netInclState : ''}
          color={hasBirthYear ? 'var(--positive)' : undefined}
        />
      </div>

      {hasBirthYear && (<>
      {/* Projection chart */}
      <Card padding="lg">
        <div className="flex items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <TrendingUp size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
          <SectionLabel as="h2">{t.pensionPage.pensionWealthOverTime}</SectionLabel>
        </div>
        {projection.length < 2 ? (
          <div className="h-[300px] grid place-items-center text-[13px]" style={{ color: 'var(--text-3)' }}>
            {t.pensionPage.alreadyAtRetirementAge}
          </div>
        ) : (
          <>
            <div className="mt-4 h-[300px] md:h-[360px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={projection} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="otpGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={CHART.forest} stopOpacity={0.92} />
                      <stop offset="100%" stopColor={CHART.forest} stopOpacity={0.92} />
                    </linearGradient>
                    <linearGradient id="ipsGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={CHART.teal} stopOpacity={0.85} />
                      <stop offset="100%" stopColor={CHART.teal} stopOpacity={0.85} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis dataKey="year" {...AXIS_PROPS} />
                  <YAxis tickFormatter={formatAxisInt} {...AXIS_PROPS_Y} width={52} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area isAnimationActive={!reduced} type="monotone" dataKey="ips" stackId="1" name="IPS" stroke={CHART.teal} fill="url(#ipsGrad)" />
                  <Area isAnimationActive={!reduced} type="monotone" dataKey="otp" stackId="1" name="OTP" stroke={CHART.forestLight} fill="url(#otpGrad)" />
                  {foreignNow > 0 && <Area isAnimationActive={!reduced} type="monotone" dataKey="foreign" stackId="1" name={t.foreignPension.short} stroke={CHART.slate} fill={CHART.slate} fillOpacity={0.85} />}
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] mt-3" style={{ color: 'var(--text-2)' }}>
              <div className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: CHART.forestLight }} />OTP</div>
              <div className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: CHART.teal }} />IPS</div>
              {foreignNow > 0 && <div className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: CHART.slate }} />{t.foreignPension.short}</div>}
            </div>
          </>
        )}
      </Card>

      {/* Pension income at withdrawal — folketrygd + OTP/IPS, net of drawdown tax */}
      <Card padding="lg">
        <div className="flex items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <Landmark size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
          <SectionLabel as="h2">{t.pensionPage.incomeAtRetirement}</SectionLabel>
        </div>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 text-[13px]">
          <div className="space-y-2">
            <LineRow label={t.pensionPage.folketrygdLifelong} value={`${formatCurrency(folketrygd.annual)}/${t.pensionPage.yrUnit}`} />
            {pension.afpEligible && (
              <LineRow label={t.pensionPage.afpLifelong} value={`${formatCurrency(afpAnnual)}/${t.pensionPage.yrUnit}`} />
            )}
            <LineRow label={`OTP · ${payoutYears} ${t.pensionPage.yrUnit}`} value={`${formatCurrency(income.otp)}/${t.pensionPage.yrUnit}`} />
            <LineRow label={`IPS · ${payoutYears} ${t.pensionPage.yrUnit}`} value={`${formatCurrency(income.ips)}/${t.pensionPage.yrUnit}`} />
            {foreign.map(f => (
              <LineRow
                key={f.id}
                label={f.status === 'later' ? t.foreignPension.laterRow.replace('{age}', String(f.startAge)).replace('{name}', () => f.name)
                  : f.status === 'ended' ? t.foreignPension.endedRow.replace('{age}', String(f.endAge)).replace('{name}', () => f.name) : f.name}
                value={`${formatCurrency(f.annual)}/${t.pensionPage.yrUnit}`}
                muted={f.status !== 'paid'}
              />
            ))}
          </div>
          <div className="space-y-2 md:border-l md:pl-8" style={{ borderColor: 'var(--border)' }}>
            <LineRow label={t.pensionPage.grossPerYear} value={formatCurrency(grossPensionAnnual)} strong />
            <LineRow label={t.pensionPage.taxDrawdown} value={`− ${formatCurrency(pensionTax.tax)}`} muted />
            <LineRow label={t.pensionPage.netPerYear} value={formatCurrency(netPensionAnnual)} strong accent />
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <SummaryTile label={t.pensionPage.netPerMonthLabel} value={formatCurrency(netPensionMonthly)} sub={t.pensionPage.inTodaysKroner} color="var(--positive)" />
          <SummaryTile
            label={t.pensionPage.replacementRatio}
            value={fmtPct(replacementPct, 0)}
            sub={t.pensionPage.inTodaysKroner}
          />
        </div>
        <p className="mt-4 text-[11px]" style={{ color: 'var(--text-3)' }}>{t.pensionPage.folketrygdNote.replace('{inflation}', () => inflationPct.toLocaleString(intlLocale(lang)))}</p>
      </Card>
      </>)}

      {/* Actual OTP/IPS balance history (renders only when ≥2 months recorded) */}
      <Suspense fallback={null}><PensionHistoryChart /></Suspense>

      {/* Keeping the balances current: each card below carries an opt-in that
          posts that scheme's monthly contribution into its stored balance. */}
      {hist.isLive && (
        <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{pa.intro}</p>
      )}

      {/* Settings — OTP */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
        <Card padding="lg">
          <div className="flex items-center justify-between gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2">
              <Briefcase size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
              <SectionLabel as="h2">OTP — {t.pensionPage.employerPension}</SectionLabel>
            </div>
            <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={restorePensionAssumptionDefaults} />
          </div>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <NumberRow label={t.otpBalance} value={pension.otpBalance} onCommit={(v) => updatePension('otpBalance', v)} suffix="kr" />
            <NumberRow label={t.pkbBalance} value={pension.pkbBalance ?? 0} onCommit={(v) => updatePension('pkbBalance', Math.max(0, v))} suffix="kr" />
            <SliderRow label={t.otpEmployerPct} value={pension.otpEmployerPct} onChange={(v) => updatePension('otpEmployerPct', v)} min={0} max={10} step={0.5} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(pension.otpEmployerPct, DEFAULT_PENSION.otpEmployerPct, 'pension.otpEmployerPct' in touched)} />} />
            <SliderRow label={t.otpEmployeePct} value={pension.otpEmployeePct} onChange={(v) => updatePension('otpEmployeePct', v)} min={0} max={5} step={0.5} suffix="%" />
            <SliderRow label={t.otpGrowthRate} value={pension.otpGrowthRate} onChange={(v) => updatePension('otpGrowthRate', v)} min={0} max={12} step={0.5} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(pension.otpGrowthRate, DEFAULT_PENSION.otpGrowthRate, 'pension.otpGrowthRate' in touched)} />} />
          </div>
          <div className="mt-5">
            <ToggleRow
              label={t.pensionPage.otpIncludesBonusesLabel}
              checked={pension.otpIncludesBonuses === true}
              onChange={(on) => changeScheme({ otpIncludesBonuses: on })}
              hint={bonuses.some(b => b.type === 'commission') ? `${t.pensionPage.otpIncludesBonusesHint} ${t.pensionPage.otpCommissionHint}` : t.pensionPage.otpIncludesBonusesHint}
            />
          </div>
          <div className="mt-5">
            <ToggleRow
              label={t.pensionPage.otpIncludesOvertimeLabel}
              checked={pension.otpIncludesOvertime === true}
              onChange={(on) => changeScheme({ otpIncludesOvertime: on })}
              hint={t.pensionPage.otpIncludesOvertimeHint}
            />
          </div>
          <div className="mt-5">
            <ToggleRow
              label={t.pensionPage.otpIncludesOnCallLabel}
              checked={pension.otpIncludesOnCall !== false}
              onChange={(on) => changeScheme({ otpIncludesOnCall: on })}
              hint={t.pensionPage.otpIncludesOnCallHint}
            />
          </div>
          <div className="mt-5">
            <ToggleRow
              label={t.pensionPage.otpUsesLastYearPayLabel}
              checked={pension.otpUsesLastYearPay === true}
              onChange={(on) => changeScheme({ otpUsesLastYearPay: on })}
              hint={t.pensionPage.otpUsesLastYearPayHint}
            />
            {otpMissingLastYear.length > 0 && (
              <p role="status" className="text-[11.5px] mt-2 leading-relaxed" style={{ color: 'var(--warning)' }}>
                {t.pensionPage.otpLastYearMissing
                  .replace('{year}', String(asOfYear - 1))
                  .replace('{jobs}', () => new Intl.ListFormat(intlLocale(lang), { type: 'conjunction' }).format(otpMissingLastYear))}
              </p>
            )}
          </div>
          {(jobs.length > 1 || otpScheme.otpJobId) && (
            <div className="mt-5">
              <label htmlFor="otp-job" className="block text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>{t.pensionPage.otpJobLabel}</label>
              <span className="block text-[11.5px] mt-1 leading-relaxed" style={{ color: 'var(--text-3)' }}>{t.pensionPage.otpJobHint}</span>
              <select
                id="otp-job"
                value={otpScheme.otpJobId ?? ''}
                onChange={(e) => changeScheme({ otpJobId: e.target.value || undefined })}
                className="mt-2 w-full h-9 px-3 rounded-[6px] text-[13px] border"
                style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
              >
                <option value="">{t.pensionPage.otpJobAll}</option>
                {jobs.map(j => <option key={j.id} value={j.id}>{`${j.employer} — ${j.role}`}</option>)}
              </select>
            </div>
          )}
          <p className="mt-4 text-[11px]" style={{ color: 'var(--text-3)' }}>
            {t.pensionPage.otpNote
              .replace('{pct}', fmtPct(pension.otpEmployerPct))
              .replace('{base}', otpNoteBase)
              .replace('{amount}', () => formatCurrency(otpAnnualContribution))}
          </p>
          {hist.isLive && (
            <AutoPostToggle
              label={pa.otpToggle}
              checked={livePension.otpAutoPost}
              onChange={(on) => {
                updatePension('otpAutoPost', on);
                // Switching on starts from this month (the first post lands next
                // month) and counts the bonus share earned so far as already in the
                // balance; the months it was off are not caught up.
                if (on) {
                  const next = switchAutoPostOn(otpSchemeFor(livePension, jobs), 'otp', otpPayBasis(otpPay, today), bonuses, today, overtime);
                  updatePension('otpLastPostedMonth', next.otpLastPostedMonth);
                  for (const key of OTP_RECORD_KEYS) updatePension(key, next[key]);
                }
              }}
              monthly={otpFixedMonthly}
              lastPostedMonth={livePension.otpLastPostedMonth}
              blockedReason={otpAnnualContribution > 0 ? null : pa.otpNeedsIncome}
            />
          )}
        </Card>

        {/* Settings — IPS */}
        <Card padding="lg">
          <div className="flex items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
            <Calculator size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
            <SectionLabel as="h2">IPS — {t.pensionPage.individualPensionSavings}</SectionLabel>
          </div>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <NumberRow label={t.ipsBalance} value={pension.ipsBalance} onCommit={(v) => updatePension('ipsBalance', v)} suffix="kr" />
            <NumberRow
              label={t.ipsAnnualContribution}
              value={pension.ipsAnnualContribution}
              onCommit={(v) => updatePension('ipsAnnualContribution', Math.min(Math.max(0, v), ipsMaxDeduction()))}
              suffix={t.common.krPerYear}
            />
            <SliderRow label={t.ipsGrowthRate} value={pension.ipsGrowthRate} onChange={(v) => updatePension('ipsGrowthRate', v)} min={0} max={12} step={0.5} suffix="%" badge={<ProvenanceBadge kind={provenanceOf(pension.ipsGrowthRate, DEFAULT_PENSION.ipsGrowthRate, 'pension.ipsGrowthRate' in touched)} />} />
          </div>
          <div className="mt-4 flex items-start gap-2 rounded-[8px] p-3" style={{ background: 'var(--positive-bg)', color: 'var(--positive)' }}>
            <Calculator size={14} className="mt-0.5 shrink-0" />
            <span className="text-[12px]">
              {`${(region === 'generic' ? t.ipsHintGeneric : t.ipsHint).replace('{amount}', formatCurrency(ipsMaxDeduction(asOfYear)))}${t.pensionPage.ipsSavePre}${formatCurrency(ipsTaxSaving)}${t.pensionPage.ipsSaveSuf}`}
            </span>
          </div>
          {hist.isLive && (
            <AutoPostToggle
              label={pa.ipsToggle}
              checked={livePension.ipsAutoPost}
              onChange={(on) => {
                updatePension('ipsAutoPost', on);
                if (on) updatePension('ipsLastPostedMonth', switchAutoPostOn(livePension, 'ips', pensionableIncome, bonuses, today).ipsLastPostedMonth);
              }}
              monthly={ipsAnnualContribution / 12}
              lastPostedMonth={livePension.ipsLastPostedMonth}
              blockedReason={ipsAnnualContribution > 0 ? null : pa.ipsNeedsContribution}
            />
          )}
        </Card>
      </div>

      {/* Settings — Folketrygd (state pension) */}
      <Card padding="lg">
        <div className="flex items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <Landmark size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
          <SectionLabel as="h2">{t.pensionPage.folketrygdTitle} — {t.pensionPage.stateProvided}</SectionLabel>
        </div>
        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
          <div>
            <NumberRow
              label={t.pensionPage.folketrygdBeholdning}
              value={pension.folketrygdBeholdning}
              onCommit={(v) => updatePension('folketrygdBeholdning', Math.max(0, v))}
              suffix="kr"
            />
            {hasBirthYear && pension.folketrygdBeholdning === 0 && (
              <button
                type="button"
                onClick={() => updatePension('folketrygdBeholdning', estimateBeholdning({ birthYear: pension.birthYear, currentYear, annualIncome: pensionableIncome }))}
                className="mt-2 text-[11px] underline underline-offset-2 hover:opacity-80 transition-opacity"
                style={{ color: 'var(--accent)' }}
              >
                {t.pensionPage.useEstimate}: {formatCurrency(currentBeholdning)}
              </button>
            )}
            <p className="mt-1 text-[11px]" style={{ color: 'var(--text-3)' }}>{t.pensionPage.folketrygdBeholdningHint}</p>
          </div>
          <div className="space-y-5">
            <div>
              <label className="text-[11px] font-semibold uppercase tracking-[0.12em] block mb-2" style={{ color: 'var(--text-3)' }}>{t.pensionPage.civilStatus}</label>
              <SegmentedControl<'single' | 'married'>
                ariaLabel={t.pensionPage.civilStatus}
                value={(pension.folketrygdSingle ?? true) ? 'single' : 'married'}
                onChange={(v) => updatePension('folketrygdSingle', v === 'single')}
                items={[{ value: 'single', label: t.pensionPage.single }, { value: 'married', label: t.pensionPage.married }]}
              />
            </div>
            <SliderRow
              label={t.pensionPage.payoutYears}
              value={pension.pensionPayoutYears}
              onChange={(v) => updatePension('pensionPayoutYears', v)}
              min={5}
              max={30}
              step={1}
              suffix={t.pensionPage.yrUnit}
            />
            <div>
              <label className="text-[11px] font-semibold uppercase tracking-[0.12em] block mb-2" style={{ color: 'var(--text-3)' }}>{t.pensionPage.afpEligibleLabel}</label>
              <SegmentedControl<'yes' | 'no'>
                ariaLabel={t.pensionPage.afpEligibleLabel}
                value={pension.afpEligible ? 'yes' : 'no'}
                onChange={(v) => updatePension('afpEligible', v === 'yes')}
                items={[{ value: 'yes', label: t.pensionPage.afpYes }, { value: 'no', label: t.pensionPage.afpNo }]}
              />
              <p className="mt-1 text-[11px]" style={{ color: 'var(--text-3)' }}>{t.pensionPage.afpHint}</p>
            </div>
          </div>
        </div>
        <p className="mt-4 text-[11px]" style={{ color: 'var(--text-3)' }}>
          {hasBirthYear
            ? `${t.pensionPage.folketrygdLifelong}: ${formatCurrency(folketrygd.annual)}/${t.pensionPage.yrUnit} · delingstall ${folketrygd.delingstall.toFixed(1)}`
            : t.pensionPage.payoutYearsHint}
        </p>
      </Card>

      {/* Settings — pension from abroad */}
      <ForeignPensionCard rows={readForeignPensions(pension.foreignPensions)} readOnly={!hist.isLive} />

      {/* Retirement target */}
      <Card padding="lg">
        <div className="flex items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <Lock size={14} strokeWidth={2} style={{ color: 'var(--text-2)' }} />
          <SectionLabel as="h2">{t.pensionPage.target}</SectionLabel>
        </div>
        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
          {profile.birthDate ? (
            <div>
              <div className="flex items-baseline mb-2">
                <label className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{t.birthYear}</label>
              </div>
              <div
                className="w-full h-10 px-3 rounded-[8px] text-[14px] font-mono border flex items-center"
                style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text-2)' }}
                title={t.pensionPage.birthYearFromProfile}
              >
                {pension.birthYear || '—'}
              </div>
              <p className="mt-1 text-[11px]" style={{ color: 'var(--text-3)' }}>{t.pensionPage.birthYearFromProfile}</p>
            </div>
          ) : (
            <NumberRow
              label={t.birthYear}
              value={pension.birthYear}
              onCommit={(v) => updatePension('birthYear', v)}
              suffix=""
            />
          )}
          <SliderRow
            label={t.retirementAge}
            value={pension.retirementAge}
            onChange={(v) => updatePension('retirementAge', v)}
            min={62}
            max={75}
            step={1}
            suffix=""
            badge={<ProvenanceBadge kind={provenanceOf(pension.retirementAge, DEFAULT_PENSION.retirementAge, 'pension.retirementAge' in touched)} />}
          />
        </div>
        <p className="mt-4 text-[11px]" style={{ color: 'var(--text-3)' }}>
          {t.pensionPage.lockedNote}
        </p>
      </Card>
    </div>
    </>
  );
};

export default PensionPage;

// Re-export the Pension type so callers can keep using the page barrel.
export type { Pension };
