import { useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { BarChart3, Pencil, RotateCcw, Settings2, Trash2 } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import {
  calcCompany, hourWaterfall, breakEvenUtilization, groupBreakEven, shownCostParts, utilizationCurve, applyLevers, ensureDeliverySelf, youEconomics,
  onCommission, DEFAULT_COMMISSION_PCT, NEUTRAL_LEVERS, LEVER_RANGES, BONUS_POOL_MAX_PCT, RESALE_MARKUP_MAX_PCT, DEFAULT_RESALE_MARKUP_PCT,
  type BreakEven, type CompanyModel, type CompanyContext, type CompanyResult, type CompanyGroup, type CompanyCostLine, type CompanyPayType, type CommissionCovers, type GroupResult,
  type CompanyLevers, type CostLinePer, type CompanyLeave, leaveRefundCap,
} from '../../lib/company/companyCost';
import { clearAccountsFit, markQuickEdited } from '../../lib/company/companySetup';
import { weekdayHolidays, corporateTaxPct } from '../../lib/norwegianCalendar';
import { otpContributionCap } from '../../lib/pension';
import { SectionLabel } from '../ui/SectionLabel';
import { AddButton, Badge, FlexBar, IconButton, InlineNumber, Row, Stat, TextRow } from './companyPieces';
import { SummaryTile } from '../ui/SummaryTile';
import { SliderRow } from '../ui/SliderRow';
import { NumberRow } from '../ui/NumberRow';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import { HourWaterfallChart, UtilizationCurveChart } from './CompanyModelCharts';
import { CompanyMeCard, CompanyExplainers, COMPANY_TOP_ANCHOR } from './CompanyMeCard';
import { BlockChip, BlockIndex, BlockNavProvider, FoldBlock, Gives, GivesNum, Key, StageHeading, type IndexStage } from './CompanyBlocks';
import { blockNo, fill } from './companyBlockNav';
import { accountsStatus } from '../../lib/company/companyCalibrate';
import { accountsResaleSharePct, resaleCostFromAccounts } from '../../lib/company/companyAccounts';
import { CompanyQuickSetup } from './CompanyQuickSetup';
import { ACCOUNTS_CARD_ANCHOR, CompanyAccountsCard } from './CompanyAccountsCard';
import { CompanyChatPill } from './CompanyChatPill';
import { companyFlow, guessGuide, guideCounts, payComparison, revenueEquation } from '../../lib/company/companyFlow';
import { useMarketWage } from '../../hooks/useMarketWage';
import { CostsAndLeft, RecipientBar, StartHere } from './CompanyMoneyBlocks';
import { CompanyMoneyFlow } from './CompanyMoneyFlow';
import { CompanyOwners } from './CompanyOwners';
import { CompanyGuessGuide } from './CompanyGuessGuide';
import { CompanyPayBlock } from './CompanyPayBlock';
import { useCompanyFormat } from './companyFormat';
import { CompanyScenarioStrip, WhatIfNotHere } from './CompanyScenarioStrip';
import { CompanyScenarios } from './CompanyScenarios';
import { CompanyHirePart } from './CompanyHirePart';
import { leversMoved } from './companyScenarioText';
import { CompanyCash } from './CompanyCash';
import { companyCash } from '../../lib/company/companyCash';
import { activeScenario } from '../../lib/company/companyScenarios';
import { hireInUse, HIRE_COST_ID, HIRE_GROUP_ID } from '../../lib/company/companyHire';
import { intlLocale } from '../../i18n/locale';

const LEVERS: Array<{ key: keyof CompanyLevers; unit: string }> = [
  { key: 'utilizationPp', unit: 'pp' },
  { key: 'ratePct', unit: '%' },
  { key: 'salaryPct', unit: '%' },
  { key: 'realizationPp', unit: 'pp' },
];

/**
 * The employer-cost page's Avansert mode: your salary inside a whole
 * consultancy. All numbers come from src/lib/company/companyCost.ts; this component
 * only lays them out and edits `companyModel`.
 */
export function CompanyModelPanel({
  model, setModel, ctx, result, calculator, calculatorSummary,
}: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  ctx: CompanyContext;
  result: CompanyResult;
  /** The salary/rate/margin calculator, shown as the last numbered block. */
  calculator: ReactNode;
  calculatorSummary: ReactNode;
}) {
  const { t, region } = useFinance();
  const c = t.companyModel;
  // "Svar på spørsmålet om videresalg" on the accounts card opens that question in the quick setup.
  const [askResale, setAskResale] = useState(0);
  const f = useCompanyFormat();
  const { locale, nf, kr, perHour, short } = f;
  const r = result;
  const y = r.you;

  const baseline = useMemo(() => calcCompany(model, ctx, NEUTRAL_LEVERS), [model, ctx]);
  const cash = useMemo(() => companyCash(model, ctx), [model, ctx]);
  const cashBaseline = useMemo(() => companyCash(model, ctx, NEUTRAL_LEVERS), [model, ctx]);
  const curve = useMemo(() => utilizationCurve(model, ctx), [model, ctx]);
  const breakEven = useMemo(() => breakEvenUtilization(model, ctx), [model, ctx]);
  const breakEvenText = breakEvenSummary(breakEven, r.meanUtilizationPct, c, nf);
  const waterfall = hourWaterfall(r);
  const flow = useMemo(() => companyFlow(model, ctx, r), [model, ctx, r]);
  const eq = useMemo(() => revenueEquation(r), [r]);
  const atNow = useMemo(() => youEconomics(model, ctx, r), [model, ctx, r]);
  // Your pay against what you bring in uses your own figures, so the what-if levers stay out of it.
  const payNow = useMemo(() => youEconomics(model, ctx, baseline), [model, ctx, baseline]);
  const pay = useMemo(() => payComparison(model, ctx, baseline, payNow), [model, ctx, baseline, payNow]);
  const market = useMarketWage(model, ctx.year);
  const bandLow = market.band?.low;
  const bandHigh = market.band?.high;
  const guide = useMemo(
    () => guessGuide(model, ctx, { marketBand: bandLow != null && bandHigh != null ? { low: bandLow, high: bandHigh } : null }),
    [model, ctx, bandLow, bandHigh],
  );
  const guideN = guideCounts(guide);
  const [hundredBy, setHundredBy] = useState<'type' | 'who'>('type');
  // A resale or depreciation edit changes the operating result, so a fit to the accounts no longer holds.
  // An unchanged value (a blur) changes nothing. A mark-up while there is no resale cost is saved,
  // but it does not move the operating result, so the fit stays.
  const setResale = (patch: Partial<NonNullable<CompanyModel['resale']>>) => setModel((m) => {
    const cost = m.resale?.cost ?? 0;
    const markupPct = m.resale?.markupPct ?? DEFAULT_RESALE_MARKUP_PCT;
    const next = { cost, markupPct, ...patch };
    if (next.cost === cost && next.markupPct === markupPct) return m;
    return next.cost === 0 && cost === 0 ? { ...m, resale: next } : clearAccountsFit({ ...m, resale: next });
  });
  const setDepreciation = (v: number) => setModel((m) => (v === (m.depreciation ?? 0) ? m : clearAccountsFit({ ...m, depreciation: v })));
  // The quick setup's resale share of the accounts' revenue, offered as the resale cost while the model has none.
  const resaleShare = accountsResaleSharePct(model);
  const resaleSuggestion = model.accounts && model.accounts.currency === 'NOK' && resaleShare > 0
    ? resaleCostFromAccounts(model.accounts, resaleShare, model.resale?.markupPct ?? DEFAULT_RESALE_MARKUP_PCT)
    : null;

  const update = (patch: Partial<CompanyModel>) => setModel((m) => ({ ...m, ...patch }));
  // An hours edit changes the model's numbers, so a fit to the accounts no longer holds (not a hand edit of groups).
  const updateHours = (patch: Partial<CompanyModel['hours']>) => setModel((m) => clearAccountsFit({ ...m, hours: { ...m.hours, ...patch } }));
  const setLever = (key: keyof CompanyLevers, v: number) => setModel((m) => ({ ...m, levers: { ...m.levers, [key]: v } }));
  const moved = leversMoved(model.levers);
  const scenario = activeScenario(model);
  const lossOn = model.clientLoss?.active === true;
  const hireOn = hireInUse(model.hire, model.groups, ctx.year) !== null;
  // What is on in "Hva om", for the folded block; empty at the baseline.
  const whatIfNames = [
    scenario && scenario !== 'baseline' ? c.scenarios.names[scenario] : moved ? c.whatIfLeversMoved : '', hireOn ? c.hire.name : '',
  ].filter(Boolean).join(c.hire.and);

  const delta = (diff: number, fmt: (v: number) => string, goodUp = true) => {
    if (Math.abs(diff) < 0.005) return <span style={{ color: 'var(--text-3)' }}>{c.sameAsBaseline}</span>;
    const good = goodUp ? diff > 0 : diff < 0;
    return (
      <>
        <span style={{ color: good ? 'var(--positive)' : 'var(--negative)' }}>{f.signed(diff, fmt)}</span> {c.vsBaseline}
      </>
    );
  };

  const leverLabel: Record<keyof CompanyLevers, string> = {
    utilizationPp: c.leverUtilization, ratePct: c.leverRate, salaryPct: c.leverSalary, realizationPp: c.leverRealization,
  };

  // ② Hours (you)
  const h = r.hours;
  const self = r.groups.find((g) => g.id === model.selfGroupId);
  const bench = Math.max(0, h.available - y.billableHours);
  const free = h.publicHolidayHours + h.holidayHours;
  const hourSegs = [
    { key: 'billed', label: c.segBilled, value: y.billableHours, color: 'var(--forest-light)', hint: c.segBilledHint },
    { key: 'bench', label: c.segBench, value: bench, color: 'var(--rust)', hint: c.segBenchHint },
    {
      key: 'free', label: c.segFree, value: free, color: 'var(--teal)',
      hint: c.segFreeHint.replace('{days}', short(model.hours.holidayDays)).replace('{holidays}', String(weekdayHolidays(ctx.year))),
    },
    { key: 'sick', label: c.segSick, value: h.sick, color: 'var(--slate)', hint: `${nf(model.hours.sickPct, 1)} %` },
    { key: 'internal', label: c.segInternal, value: h.internal, color: 'var(--slate)', hint: `${nf(model.hours.internalPct, 1)} %` },
  ];

  // ④ Each 100 of revenue
  const per100 = (v: number) => (r.revenue > 0 ? Math.max(0, v) / r.revenue * 100 : 0);
  const revenueSegs = [
    { key: 'people', label: c.segPeople, value: per100(r.peopleCost), color: 'var(--teal)', hint: c.plPeopleSub },
    { key: 'other', label: c.segOther, value: per100(r.linesTotal), color: 'var(--slate)', hint: c.plOther },
    ...(r.resaleCost > 0 ? [{ key: 'sub', label: c.segSub, value: per100(r.resaleCost), color: 'var(--text-2)', hint: c.plSubCost }] : []),
    ...(r.depreciation > 0 ? [{ key: 'dep', label: c.segDep, value: per100(r.depreciation), color: 'var(--text-3)', hint: c.plDep }] : []),
    { key: 'bonus', label: c.segBonus, value: per100(r.bonus), color: 'var(--brass-dim)', hint: c.plBonusSub },
    { key: 'result', label: c.segResult, value: per100(r.ebit), color: 'var(--forest-light)', hint: c.plEbit },
  ];

  const perLabel: Record<CostLinePer, string> = { company: c.perCompany, head: c.perHead, pctOfSalary: c.perPctOfSalary };
  const unitLabel: Record<CostLinePer, string> = { company: c.unitPerCompany, head: c.unitPerHead, pctOfSalary: c.unitPctSalary };

  // Index dots: a mismatch with the accounts, and guesses in the quick setup.
  const status = useMemo(() => (region === 'no' ? accountsStatus(model, ctx) : null), [region, model, ctx]);
  const guesses = model.quick ? new Set([...model.quick.uncertain, ...model.quick.dontKnow]).size : 0;

  const stages: IndexStage[] = [
    {
      id: 'check', label: c.stageCheck, items: [
        ...(region === 'no' ? [{ id: ACCOUNTS_CARD_ANCHOR, n: blockNo(ACCOUNTS_CARD_ANCHOR), title: c.accountsTitle, dot: status?.match === 'mismatch' ? 'negative' as const : undefined }] : []),
        { id: 'quick', n: blockNo('quick'), title: c.quickTitle, dot: guesses > 0 ? 'warning' as const : undefined },
        { id: 'guide', n: blockNo('guide'), title: c.guideTitle },
      ],
    },
    {
      id: 'inputs', label: c.stageInputs, items: [
        { id: 'people', n: blockNo('people'), title: c.peopleTitle }, { id: 'hours', n: blockNo('hours'), title: c.hoursTitle }, { id: 'costs', n: blockNo('costs'), title: c.costsTitle },
      ],
    },
    {
      id: 'explore', label: c.stageExplore, items: [
        { id: 'start', n: blockNo('start'), title: c.startTitle }, { id: 'result', n: blockNo('result'), title: c.resultTitle },
        { id: 'flow', n: blockNo('flow'), title: c.flowTitle }, { id: 'cash', n: blockNo('cash'), title: c.cash.title },
        { id: 'money', n: blockNo('money'), title: c.moneyTitle }, { id: 'owners', n: blockNo('owners'), title: c.ownersTitle },
        { id: 'yourHour', n: blockNo('yourHour'), title: c.youTimeTitle }, { id: 'whatIf', n: blockNo('whatIf'), title: c.whatIfTitle },
        { id: 'pay', n: blockNo('pay'), title: c.payTitle }, { id: 'calc', n: blockNo('calc'), title: c.calcFolded },
      ],
    },
  ];

  return (
    <BlockNavProvider>
    <div className="space-y-4 md:space-y-5">
      <BlockIndex ariaLabel={c.indexAria} top={{ id: COMPANY_TOP_ANCHOR, label: c.indexTop }} stages={stages} extra={{ id: 'readMore', label: c.readMore }} />
      <CompanyChatPill model={model} />
      <CompanyMeCard model={model} setModel={setModel} ctx={ctx} result={r} atNow={atNow} market={market} />

      <StageHeading id="check" title={c.stageCheck} sub={c.stageCheckSub} />
      {/* Brønnøysund is Norwegian, so the accounts card is for region Norway only, as the market pay. */}
      {region === 'no' && <CompanyAccountsCard model={model} setModel={setModel} ctx={ctx} onAskResale={() => setAskResale((n) => n + 1)} />}
      <CompanyQuickSetup model={model} setModel={setModel} ctx={ctx} askResale={askResale} />
      <FoldBlock id="guide" n={blockNo('guide')} title={c.guideTitle} summary={fill(c.guideSum, { typical: <Key>{guideN.typical}</Key>, off: guideN.off })}>
        <WhatIfNotHere model={model} year={ctx.year} />
        <CompanyGuessGuide rows={guide} />
      </FoldBlock>

      <StageHeading id="inputs" title={c.stageInputs} sub={c.stageInputsSub} />
      <FoldBlock
        id="people"
        n={blockNo('people')}
        title={c.peopleTitle}
        summary={fill(c.peopleSummary, { heads: short(r.heads), fte: <Key>{short(r.deliveryFte)}</Key> })}
      >
        <p className="mb-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.peopleWhy}</p>
        <PeopleEditor model={model} setModel={setModel} ctx={ctx} result={r} />
      </FoldBlock>

      <FoldBlock id="hours" n={blockNo('hours')} title={c.hoursTitle} summary={fill(c.hoursSummary, { hours: <Key>{nf(y.billableHours)}</Key> })}>
        <p className="mb-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.hoursWhy.replace('{paid}', nf(h.paid))}</p>
        <FlexBar segs={hourSegs} fmt={(v) => `${nf(v)} ${t.common.hourUnit}`} />
        <div className="mt-4">
          <Row label={c.rowWeekdays.replace('{year}', String(ctx.year)).replace('{hpd}', nf(ctx.hoursPerDay, 1))} value={`${nf(h.paid, 1)} ${t.common.hourUnit}`} />
          <Row
            label={c.rowFree.replace('{holidays}', String(weekdayHolidays(ctx.year)))}
            sub={<span data-guide-field="holidayDays"><InlineNumber value={model.hours.holidayDays} onCommit={(v) => updateHours({ holidayDays: Math.min(366, Math.max(0, v)) })} suffix={c.rowHolidayDays} ariaLabel={c.rowHolidayDays} /></span>}
            value={`−${nf(free, 1)} ${t.common.hourUnit}`}
          />
          <Row
            label={c.rowSick}
            sub={<span data-guide-field="sick"><InlineNumber value={model.hours.sickPct} onCommit={(v) => updateHours({ sickPct: Math.min(100, Math.max(0, v)) })} suffix={c.unitPctWorkTime} ariaLabel={c.segSick} /></span>}
            value={`−${nf(h.sick)} ${t.common.hourUnit}`}
          />
          <Row
            label={c.rowInternal}
            sub={<span data-guide-field="internal"><InlineNumber value={model.hours.internalPct} onCommit={(v) => updateHours({ internalPct: Math.min(100, Math.max(0, v)) })} suffix={c.unitPctWorkTime} ariaLabel={c.segInternal} /></span>}
            value={`−${nf(h.internal)} ${t.common.hourUnit}`}
          />
          <Row label={c.rowAvailable} value={`${nf(h.available)} ${t.common.hourUnit}`} muted />
          <Row label={c.rowShare} sub={self && h.available > 0 ? `${(y.billableHours / h.available * 100).toLocaleString(locale, { maximumFractionDigits: 1 })} %` : '–'} value="" />
          {model.self && self && (
            <Row
              label={c.selfOwn}
              sub={c.selfOwnSub
                .replace('{pct}', (model.self.billablePct ?? self.billablePct).toLocaleString(locale, { maximumFractionDigits: 1 }))
                .replace('{rate}', nf(model.self.hourlyRate ?? self.hourlyRate))}
              value={<Button size="sm" variant="secondary" onClick={() => setModel((m) => { const { self: _self, ...rest } = m; return markQuickEdited(rest); })}>{c.selfClear}</Button>}
            />
          )}
          <Row label={c.rowBillable} value={`${nf(y.billableHours)} ${t.common.hourUnit}`} emphasis />
        </div>
      </FoldBlock>

      <FoldBlock
        id="costs"
        n={blockNo('costs')}
        title={c.costsTitle}
        summary={fill(c.costsSum, { total: <Key>{kr(r.linesTotal)}</Key>, perHour: kr(r.overheadPerBillableHour) })}
      >
        <p className="mb-2 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.costsWhy}</p>
        <CostEditor model={model} setModel={setModel} perLabel={perLabel} unitLabel={unitLabel} result={r} />
        <Row
          label={c.bonusPool}
          sub={c.bonusPoolSub}
          value={<span data-guide-field="bonus"><InlineNumber value={model.bonus.poolPct} onCommit={(v) => setModel((m) => {
            const poolPct = Math.min(BONUS_POOL_MAX_PCT, Math.max(0, v));
            // A changed pool is a hand edit: the quick setup's bonus answer no longer holds.
            return poolPct === m.bonus.poolPct ? m : markQuickEdited({ ...m, bonus: { ...m.bonus, poolPct } });
          })} suffix="%" ariaLabel={c.bonusPool} /></span>}
        />
        <Gives>{c.givesPrefix} {fill(c.givesBonus, { bonus: <GivesNum>{kr(r.bonus)}</GivesNum> })}</Gives>
        <div className="mt-2"><Row label={c.sumYear} sub={c.sumYearSub} value={kr(r.linesTotal)} emphasis /></div>
        <div className="mt-5 pt-4 border-t grid grid-cols-1 sm:grid-cols-2 gap-5" style={{ borderColor: 'var(--border)' }}>
          <div data-guide-field="resale">
            <NumberRow label={c.resaleCost} value={model.resale?.cost ?? 0} suffix={c.unitPerCompany}
              onCommit={(v) => setResale({ cost: Math.max(0, v) })} />
            <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.resaleCostHint}</p>
            {resaleSuggestion != null && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-2)' }}>
                <span>{c.resaleFromAccounts.replace('{pct}', short(resaleShare))
                  .replace('{year}', String(model.accounts?.year ?? '')).replace('{cost}', kr(resaleSuggestion))}</span>
                <Button size="sm" variant="secondary" onClick={() => setResale({ cost: Math.round(resaleSuggestion) })}>
                  {c.resaleUse}
                </Button>
              </div>
            )}
          </div>
          <div data-guide-field="markup">
            <NumberRow label={c.resaleMarkup} value={model.resale?.markupPct ?? DEFAULT_RESALE_MARKUP_PCT} suffix="%"
              onCommit={(v) => setResale({ markupPct: Math.min(RESALE_MARKUP_MAX_PCT, Math.max(0, v)) })} />
            {r.resaleCost > 0 && (
              <Gives>{c.givesPrefix} {fill(c.givesResale, { revenue: <GivesNum>{kr(r.resaleRevenue)}</GivesNum>, margin: <GivesNum>{kr(r.resaleRevenue - r.resaleCost)}</GivesNum> })}</Gives>
            )}
          </div>
          <div>
            <NumberRow label={c.depreciationLabel} value={model.depreciation ?? 0} suffix={c.unitPerCompany}
              onCommit={(v) => setDepreciation(Math.max(0, v))} />
            <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.depreciationHint}</p>
          </div>
        </div>
      </FoldBlock>

      <StageHeading id="explore" title={c.stageExplore} sub={c.stageExploreSub} />
      <FoldBlock id="start" n={blockNo('start')} title={c.startTitle} summary={fill(c.startSum, { revenue: <Key>{kr(r.revenue)}</Key> })}>
        <StartHere eq={eq} />
      </FoldBlock>
      <FoldBlock
        id="result"
        n={blockNo('result')}
        title={c.resultTitle}
        summary={fill(c.resultSum, { ebit: <Key>{kr(r.ebit)}</Key>, pct: nf(r.marginPct, 1) })}
      >
        <CompanyScenarioStrip model={model} year={ctx.year} />
        <Row label={c.plRevenue} sub={c.plRevenueSub} value={kr(r.consultingRevenue)} />
        {r.resaleRevenue > 0 && (
          <Row label={c.plResale} sub={c.plResaleSub.replace('{pct}', short(model.resale?.markupPct ?? 0))} value={kr(r.resaleRevenue)} />
        )}
        <Row label={c.plPeople} sub={c.plPeopleSub} value={`− ${kr(r.peopleCost)}`} />
        <Row label={c.plOther} value={`− ${kr(r.linesTotal)}`} />
        {r.resaleCost > 0 && <Row label={c.plSubCost} value={`− ${kr(r.resaleCost)}`} />}
        {r.depreciation > 0 && <Row label={c.plDep} value={`− ${kr(r.depreciation)}`} />}
        <Row label={c.plBonus} sub={c.plBonusSub} value={`− ${kr(r.bonus)}`} />
        <Row label={c.plEbit} value={<span style={{ color: r.ebit < 0 ? 'var(--negative)' : 'var(--positive)' }}>{kr(r.ebit)}</span>} emphasis />
        {r.interest > 0 && <Row label={c.plInterest} value={`− ${kr(r.interest)}`} muted />}
        <Row label={(r.payout > 0 ? c.plKept : c.plTax).replace('{pct}', String(corporateTaxPct(ctx.year)))} value={kr(r.kept)} muted />
        <div className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <SectionLabel>{c.hundredTitle}</SectionLabel>
            <SegmentedControl<'type' | 'who'>
              ariaLabel={c.hundredTitle}
              value={hundredBy}
              onChange={setHundredBy}
              items={[{ value: 'type', label: c.hundredByType }, { value: 'who', label: c.hundredByWho }]}
            />
          </div>
          {hundredBy === 'type'
            ? <FlexBar segs={revenueSegs} fmt={(v) => f.per100(v)} legendFmt={(v) => f.per100(v, 0)} />
            : <RecipientBar flow={flow} ebit={r.ebit} />}
        </div>
        <div className="mt-5 grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat label={c.kpiRevenuePerFte} value={kr(r.kpis.revenuePerFte)} />
          <Stat label={c.kpiMargin} value={kr(r.kpis.grossMarginPerFte)} />
          <Stat label={c.kpiDeliveryShare} value={`${nf(r.kpis.deliverySharePct)} %`} />
          <Stat label={c.kpiUtilReal} value={`${nf(r.meanUtilizationPct)} % · ${nf(y.realizationPct)} %`} />
        </div>
      </FoldBlock>

      <FoldBlock id="flow" n={blockNo('flow')} title={c.flowTitle} summary={fill(c.flowSum, { owners: kr(r.payout), kept: <Key>{kr(r.kept)}</Key> })}>
        <CompanyMoneyFlow flow={flow} eq={eq} />
      </FoldBlock>

      <FoldBlock id="cash" n={blockNo('cash')} title={c.cash.title} summary={fill(c.cash.summary, { balance: <Key>{f.amount(cash.lowest.balance)}</Key>, month: f.month(cash.lowest.month) })}>
        <CompanyCash model={model} setModel={setModel} cash={cash} baseline={moved || lossOn || hireOn ? cashBaseline : null} year={ctx.year} result={r} />
      </FoldBlock>

      <FoldBlock id="money" n={blockNo('money')} title={c.moneyTitle} summary={fill(c.moneySum, { costs: <Key>{kr(r.revenue - r.ebit)}</Key>, left: kr(r.ebit) })}>
        <CostsAndLeft model={model} ctx={ctx} r={r} flow={flow} eq={eq} />
      </FoldBlock>

      <FoldBlock
        id="owners"
        n={blockNo('owners')}
        title={c.ownersTitle}
        summary={(model.owners ?? []).length
          ? fill(c.ownersSum, { n: String((model.owners ?? []).length), payout: <Key>{kr(r.payout)}</Key> })
          : fill(c.ownersSumNone, { payout: <Key>{kr(r.payout)}</Key> })}
      >
        <CompanyOwners model={model} setModel={setModel} ctx={ctx} r={r} flow={flow} />
      </FoldBlock>

      <FoldBlock
        id="yourHour"
        n={blockNo('yourHour')}
        title={c.youTimeTitle}
        summary={fill(c.youTimeSum, { rate: <Key>{perHour(y.breakEvenRate)}</Key>, cost: kr(y.realCost) })}
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
          <SummaryTile label={c.tileOwn} value={kr(y.ownCost)} sub={c.tileOwnSub} color="var(--violet)" />
          <SummaryTile label={c.tileShare} value={`${y.share >= 0 ? '+' : '−'}${kr(Math.abs(y.share))}`} sub={c.tileShareSub.replace('{fte}', short(r.deliveryFte))} />
          <SummaryTile
            label={c.tileReal}
            value={kr(y.realCost)}
            sub={c.tileRealSub.replace('{pct}', nf(y.gross > 0 ? (y.realCost / y.gross - 1) * 100 : 0))}
          />
          <SummaryTile
            label={c.tileBreakEven}
            value={perHour(y.breakEvenRate)}
            sub={c.tileBreakEvenSub.replace('{hours}', nf(y.billableHours))}
            color="var(--violet)"
          />
        </div>
        <p className="mt-2 text-[11px]" style={{ color: 'var(--text-3)' }}>{c.simpleSettingsHint}</p>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <SectionLabel icon={<BarChart3 />}>{c.wfTitle}</SectionLabel>
          <span className="text-[12px] font-mono" style={{ color: 'var(--brass)' }}>{c.wfTag}</span>
        </div>
        <p className="mt-3 mb-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.wfIntro}</p>
        <HourWaterfallChart
          w={waterfall}
          realizationPct={y.realizationPct}
          salaryHint={c.wfSalaryHint.replace('{gross}', kr(y.gross)).replace('{hours}', nf(y.billableHours))}
        />
        <p className="mt-2 text-[12px] text-center" style={{ color: 'var(--text-2)' }}>
          {c.wfRealCost.replace('{rate}', kr(y.breakEvenRate))}
        </p>
      </FoldBlock>

      <FoldBlock
        id="whatIf"
        n={blockNo('whatIf')}
        title={c.whatIfTitle}
        summary={hireOn || (scenario && scenario !== 'baseline')
          ? fill(c.scenarios.summary, { name: whatIfNames, ebit: <Key>{f.amount(r.ebit)}</Key> })
          : <>{moved ? c.whatIfLeversMoved : c.whatIfLeversZero} · {breakEvenText}</>}
      >
        <CompanyScenarios model={model} setModel={setModel} ctx={ctx} result={r} />
        <CompanyHirePart model={model} setModel={setModel} ctx={ctx} cash={cash} />
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <SectionLabel icon={<Settings2 />}>{c.leversTitle}</SectionLabel>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" leadingIcon={<RotateCcw />} disabled={!moved} onClick={() => update({ levers: { ...NEUTRAL_LEVERS } })}>
              {c.resetLevers}
            </Button>
            <Button size="sm" variant="primary" disabled={!moved} onClick={() => setModel((m) => markQuickEdited(applyLevers(m)))}>
              {c.saveBaseline}
            </Button>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-8 gap-y-6">
          <div>
            <p className="text-[12px] mb-5" style={{ color: 'var(--text-3)' }}>{c.leversIntro}{lossOn && ` ${c.scenarios.lossNotSaved}`}{hireOn && ` ${c.hire.notSaved}`}{model.groups.some(onCommission) && ` ${c.leversCommission}`}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
              {LEVERS.map((l) => (
                <SliderRow
                  key={l.key}
                  label={leverLabel[l.key]}
                  value={model.levers[l.key]}
                  onChange={(v) => setLever(l.key, v)}
                  min={LEVER_RANGES[l.key].min}
                  max={LEVER_RANGES[l.key].max}
                  step={1}
                  suffix={l.unit}
                />
              ))}
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <SectionLabel>{c.curveTitle}</SectionLabel>
              <div className="flex items-center gap-3 text-[11px]" style={{ color: 'var(--text-2)' }}>
                <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--brass)' }} />{c.curveNow}</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-3 border-t border-dashed" style={{ borderColor: 'var(--text-2)' }} />{c.curveBaseline}</span>
              </div>
            </div>
            <UtilizationCurveChart
              points={curve}
              nowUtil={r.meanUtilizationPct}
              nowEbit={r.ebit}
              baseUtil={baseline.meanUtilizationPct}
              baseEbit={baseline.ebit}
              breakEven={breakEven}
            />
            <p className="mt-2 text-[11px]" style={{ color: 'var(--text-3)' }}>{c.curveXHint}</p>
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Stat
                label={c.statEbit}
                value={kr(r.ebit)}
                color={r.ebit < 0 ? 'var(--negative)' : 'var(--positive)'}
                sub={delta(r.ebit - baseline.ebit, (v) => kr(v))}
              />
              <Stat label={c.statMargin} value={`${nf(r.marginPct, 1)} %`} sub={delta(r.marginPct - baseline.marginPct, (v) => `${nf(v, 1)} pp`)} />
              <Stat label={c.statBreakEven} value={perHour(y.breakEvenRate)} sub={delta(y.breakEvenRate - baseline.you.breakEvenRate, perHour, false)} />
            </div>
          </div>
        </div>
      </FoldBlock>

      <FoldBlock
        id="pay"
        n={blockNo('pay')}
        title={c.payTitle}
        summary={pay.target && pay.change
          ? fill(c.paySum, { target: <Key>{kr(pay.target.gross)}</Key>, cost: kr(pay.change.cost) })
          : c.paySumNone}
      >
        <CompanyPayBlock model={model} setModel={setModel} p={pay} y={payNow} market={market} year={ctx.year} />
      </FoldBlock>

      <FoldBlock
        id="calc"
        n={blockNo('calc')}
        title={c.calcFolded}
        chip={<BlockChip tone="positive">{c.usesRealCost}</BlockChip>}
        summary={calculatorSummary}
      >
        {calculator}
      </FoldBlock>

      <FoldBlock id="readMore" title={c.readMore} muted summary={`${c.explainMoneyTitle} · ${c.explainArgsTitle}`}>
        <CompanyExplainers />
      </FoldBlock>
    </div>
    </BlockNavProvider>
  );
}

// ─── 3 People ─────────────────────────────────────────────────────────

function PeopleEditor({ model, setModel, ctx, result }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  ctx: CompanyContext;
  result: CompanyResult;
}) {
  const { t } = useFinance();
  const c = t.companyModel;
  const { locale, nf, kr } = useCompanyFormat();
  const [editing, setEditing] = useState<string | null>(null);

  // Your group must stay a delivery group, also after a kind change or a removal.
  // Every edit here is a hand edit, so the quick setup asks before it rebuilds.
  const patch = (id: string, p: Partial<CompanyGroup>) =>
    setModel((m) => markQuickEdited(ensureDeliverySelf({ ...m, groups: m.groups.map((g) => (g.id === id ? { ...g, ...p } : g)) })));
  const remove = (id: string) => setModel((m) => markQuickEdited(ensureDeliverySelf({ ...m, groups: m.groups.filter((g) => g.id !== id) })));
  // Parental leave is a hand edit too: the quick setup's leave answer no longer holds.
  const patchLeave = (p: Partial<CompanyLeave>) => setModel((m) => markQuickEdited({ ...m, leave: { count: 0, fullPay: true, ...m.leave, ...p } }));
  const leave = result.leave;
  const fullPay = model.leave?.fullPay ?? true;
  const groupResult = (id: string) => result.groups.find((g) => g.id === id);
  const add = () => {
    const id = crypto.randomUUID();
    setModel((m) => markQuickEdited({
      ...m,
      groups: [...m.groups, { id, name: c.newGroup, kind: 'delivery', count: 1, avgGross: 700_000, billablePct: 80, hourlyRate: 1200, realizationPct: 95 }],
      selfGroupId: m.selfGroupId ?? id,
    }));
    setEditing(id);
  };

  return (
    <div className="space-y-2.5">
      {model.groups.map((g) => {
        const isSelf = g.id === model.selfGroupId;
        const commission = onCommission(g);
        const res = groupResult(g.id);
        return (
          <div key={g.id} className="rounded-[8px] px-3.5 py-3" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                <span className="text-[13px] font-semibold [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>{g.name || '–'}</span>
                {isSelf && <Badge tone="brass">{c.you}</Badge>}
                <Badge>{g.kind === 'delivery' ? c.delivery : c.support}</Badge>
                {commission && <Badge>{c.commissionBadge}</Badge>}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[13px] font-mono tabular-nums mr-1" style={{ color: 'var(--text-1)' }}>{g.count.toLocaleString(locale)}</span>
                <IconButton label={editing === g.id ? c.done : c.edit} onClick={() => setEditing(editing === g.id ? null : g.id)}><Pencil /></IconButton>
              </div>
            </div>
            <div className="mt-1 text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>
              {(commission
                ? c.groupCommission.replace('{pct}', (g.commissionPct ?? 0).toLocaleString(locale))
                : c.groupFixed.replace('{gross}', nf(g.avgGross))).replace('{billable}', String(g.billablePct))}
              {g.hourlyRate > 0 && ` · ${c.groupRate.replace('{rate}', nf(g.hourlyRate)).replace('{real}', String(g.realizationPct))}`}
            </div>
            {editing === g.id && (
              <div className="mt-4 pt-4 border-t space-y-4" style={{ borderColor: 'var(--border)' }}>
                <TextRow label={c.fieldName} value={g.name} onCommit={(v) => patch(g.id, { name: v })} />
                <div className="flex flex-wrap items-center gap-3">
                  <SegmentedControl<CompanyGroup['kind']>
                    ariaLabel={c.fieldKind}
                    value={g.kind}
                    onChange={(kind) => patch(g.id, { kind })}
                    items={[{ value: 'delivery', label: c.delivery }, { value: 'support', label: c.support }]}
                  />
                  {g.kind === 'delivery' && (
                    <label className="inline-flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-2)' }}>
                      <input type="radio" name="company-self-group" checked={isSelf} onChange={() => setModel((m) => markQuickEdited({ ...m, selfGroupId: g.id }))} style={{ accentColor: 'var(--accent)' }} />
                      {c.isYourGroup}
                    </label>
                  )}
                </div>
                {g.kind === 'delivery' && (
                  <div className="flex flex-wrap items-center gap-3">
                    <FieldLabel>{c.fieldPayType}</FieldLabel>
                    <SegmentedControl<CompanyPayType>
                      ariaLabel={c.fieldPayType}
                      value={commission ? 'commission' : 'fixed'}
                      onChange={(payType) => patch(g.id, payType === 'commission'
                        ? { payType, commissionPct: g.commissionPct ?? DEFAULT_COMMISSION_PCT, commissionCovers: g.commissionCovers ?? 'pay' }
                        : { payType })}
                      items={[{ value: 'fixed', label: c.payFixed }, { value: 'commission', label: c.payCommission }]}
                    />
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
                  <NumberRow label={c.fieldCount} value={g.count} onCommit={(v) => patch(g.id, { count: Math.max(0, v) })} suffix={c.unitFte} />
                  {commission ? (
                    <div>
                      <NumberRow label={c.fieldCommission} value={g.commissionPct ?? 0} onCommit={(v) => patch(g.id, { commissionPct: Math.min(100, Math.max(0, v)) })} suffix={c.unitPctInvoiced} />
                      <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.commissionHint}</p>
                    </div>
                  ) : (
                    <div>
                      <NumberRow label={c.fieldGross} value={g.avgGross} onCommit={(v) => patch(g.id, { avgGross: Math.max(0, v) })} suffix={t.common.krPerYear} />
                      <Gives>{c.givesPrefix} {fill(c.givesGroupCost, { cost: <GivesNum>{kr(res?.costPerFte ?? 0)}</GivesNum> })}</Gives>
                    </div>
                  )}
                  <div>
                    <NumberRow label={c.fieldBillable} value={g.billablePct} onCommit={(v) => patch(g.id, { billablePct: Math.min(100, Math.max(0, v)) })} suffix={c.unitPctAvailable} />
                    <Gives>{c.givesPrefix} {fill(c.givesBillable, { hours: <GivesNum>{nf(res?.billableHours ?? 0)}</GivesNum> })}</Gives>
                  </div>
                  <NumberRow label={c.fieldRate} value={g.hourlyRate} onCommit={(v) => patch(g.id, { hourlyRate: Math.max(0, v) })} suffix={c.unitKrPerHourExVat} />
                  <div>
                    <NumberRow label={c.fieldRealization} value={g.realizationPct} onCommit={(v) => patch(g.id, { realizationPct: Math.min(100, Math.max(0, v)) })} suffix={c.unitPctBilled} />
                    <Gives>{c.givesPrefix} {fill(c.givesRealization, { pct: <GivesNum>{g.realizationPct.toLocaleString(locale)}</GivesNum> })}</Gives>
                  </div>
                </div>
                {commission && res && (
                  <CommissionCost g={res} model={model} ctx={ctx} onCovers={(commissionCovers) => patch(g.id, { commissionCovers })} />
                )}
                <div className="flex justify-between gap-2">
                  <Button size="sm" variant="danger" leadingIcon={<Trash2 />} onClick={() => { remove(g.id); setEditing(null); }}>{c.remove}</Button>
                  <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>{c.done}</Button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {/* Parental leave: not a group, but people the company pays for who bill nothing. */}
      <div className="rounded-[8px] px-3.5 py-3" style={{ background: 'var(--surface-2)' }}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>{c.leaveTitle}</span>
            <Badge>{c.leaveChip}</Badge>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[13px] font-mono tabular-nums mr-1" style={{ color: 'var(--text-1)' }}>{leave.count.toLocaleString(locale)}</span>
            <IconButton label={editing === LEAVE_ROW ? c.done : c.edit} onClick={() => setEditing(editing === LEAVE_ROW ? null : LEAVE_ROW)}><Pencil /></IconButton>
          </div>
        </div>
        <div className="mt-1 text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>
          {fullPay ? c.leaveMetaFull.replace('{gross}', nf(leave.gross)) : c.leaveMetaNav}
        </div>
        {editing === LEAVE_ROW && (
          <div className="mt-4 pt-4 border-t space-y-3" style={{ borderColor: 'var(--border)' }}>
            <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{c.leaveHint} {c.leaveSalaryNote}</p>
            <NumberRow label={c.leaveCount} value={model.leave?.count ?? 0} onCommit={(v) => patchLeave({ count: Math.max(0, v) })} suffix={c.unitFte} />
            <label className="inline-flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-2)' }}>
              <input type="checkbox" checked={fullPay} onChange={(e) => patchLeave({ fullPay: e.target.checked })} style={{ accentColor: 'var(--accent)' }} />
              {c.leaveFullPay}
            </label>
            <Gives>
              {c.givesPrefix}{' '}
              {fullPay
                ? fill(c.leaveGivesFull, { cap: <GivesNum>{kr(leaveRefundCap(ctx.year))}</GivesNum>, cost: <GivesNum>{kr(leave.costPerFte)}</GivesNum> })
                : c.leaveGivesNav}
            </Gives>
            <div className="flex justify-end">
              <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>{c.done}</Button>
            </div>
          </div>
        )}
      </div>
      <HireInPeople result={result} />
      <AddButton onClick={add}>{c.addGroup}</AddButton>
    </div>
  );
}

const FieldLabel = ({ children }: { children: ReactNode }) => (
  <span className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>{children}</span>
);

/** Where the company goes from loss to profit, or back: a minimum, a maximum, both, or none. */
function breakEvenSummary(be: BreakEven | null, now: number, c: ReturnType<typeof useFinance>['t']['companyModel'], nf: (v: number) => string): ReactNode {
  if (!be) return c.whatIfNoBreakEven;
  const { utilizationPct: min, maxUtilizationPct: max } = be;
  const key = (v: number) => <Key>{nf(v)}</Key>;
  const limits = [min, max].filter((v) => v != null);
  if (be.severalRanges) return fill(c.whatIfSeveral, { pct: key(limits.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))) });
  if (max == null) return fill(c.whatIfBreakEven, { pct: key(min ?? 0) });
  return min == null ? fill(c.whatIfMaximum, { max: key(max) }) : fill(c.whatIfBetween, { pct: key(min), max: key(max) });
}

/** What a commission group's % covers, and one FTE's cost line by line. `g` is the result with the levers, as the "Gir" lines. */
function CommissionCost({ g, model, ctx, onCovers }: { g: GroupResult; model: CompanyModel; ctx: CompanyContext; onCovers: (v: CommissionCovers) => void }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const { locale, nf, kr, perHour } = useCompanyFormat();
  const loss = g.commissionCovers !== 'all' && g.costPerFte > g.revenuePerFte;
  const noBreakEven = useMemo(() => loss && !groupBreakEven(model, ctx, g.id), [loss, model, ctx, g.id]);
  if (!g.costParts) return null;
  const p = shownCostParts(g.costParts);
  const covers = g.commissionCovers ?? 'pay';
  const pct = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 2 });
  const sub = (text: string, v: number) => text.replace('{pct}', pct(v));
  // Above 12G the pension % no longer applies to the whole pay.
  const pensionSub = ctx.otpCap && g.costParts.gross > otpContributionCap(ctx.year) ? c.groupPensionCapped : c.groupPctSub;
  // From the rounded lines, so what is shown adds up.
  const kept = Math.round(g.revenuePerFte) - p.total;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <FieldLabel>{c.fieldCovers}</FieldLabel>
        <SegmentedControl<CommissionCovers>
          ariaLabel={c.fieldCovers}
          value={covers}
          onChange={onCovers}
          items={[{ value: 'pay', label: c.coversPay }, { value: 'all', label: c.coversAll }]}
        />
      </div>
      <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>{c.coversHint}</p>
      <div className="mt-4" data-testid="commission-cost">
        <FieldLabel>{c.groupCostTitle}</FieldLabel>
        <div className="mt-1">
          <Row
            label={c.groupInvoiced}
            sub={c.groupInvoicedSub.replace('{hours}', nf(g.billableHours, 1)).replace('{rate}', nf(g.hourlyRate)).replace('{real}', pct(g.realizationPct))}
            value={kr(g.revenuePerFte)}
          />
          <Row label={c.groupPay} sub={sub(covers === 'all' ? c.groupPaySubAll : c.groupPaySub, g.commissionPct ?? 0)} value={kr(p.gross)} />
          <Row label={c.groupHoliday} sub={sub(c.groupHolidaySub, ctx.costConfig.feriepengesatsPct)} value={kr(p.holiday)} />
          <Row label={c.groupPension} sub={sub(pensionSub, ctx.otpPct)} value={kr(p.pension)} />
          <Row label={c.groupAga} sub={sub(c.groupPctSub, ctx.costConfig.payrollTaxPct)} value={kr(p.aga)} />
          <Row label={c.groupCost} value={kr(p.total)} emphasis />
        </div>
        <Gives>{c.givesPrefix} {fill(c.givesGroupKept, { kept: <GivesNum>{kr(kept)}</GivesNum> })}</Gives>
        {loss && (
          <p className="mt-3 text-[12px] rounded-[6px] px-3 py-2" style={{ background: 'var(--warning-bg)', color: 'var(--brass)' }} role="status">
            {c.commissionLoss.replace('{loss}', perHour((g.costPerFte - g.revenuePerFte) / g.billableHours))}{noBreakEven && ` ${c.commissionNoBreakEven}`}
          </p>
        )}
      </div>
    </div>
  );
}

/** The editing key of the parental-leave row; group ids are UUIDs or short words, never this. */
const LEAVE_ROW = '__leave__';

// ─── 5 Cost lines ─────────────────────────────────────────────────────

/** The new hire is not in the groups above, but it is in the block's headcount. */
function HireInPeople({ result }: { result: CompanyResult }) {
  const { t } = useFinance();
  const { short } = useCompanyFormat();
  const row = result.groups.find((g) => g.id === HIRE_GROUP_ID);
  return row ? <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>{t.companyModel.hire.inPeople.replace('{fte}', short(row.count))}</p> : null;
}

function CostEditor({
  model, setModel, perLabel, unitLabel, result,
}: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  perLabel: Record<CostLinePer, string>;
  unitLabel: Record<CostLinePer, string>;
  result: CompanyResult;
}) {
  const { t, lang, formatCurrencyShort } = useFinance();
  const c = t.companyModel;
  const locale = intlLocale(lang);
  const [editing, setEditing] = useState<string | null>(null);

  const patch = (id: string, p: Partial<CompanyCostLine>) =>
    setModel((m) => markQuickEdited({ ...m, costs: m.costs.map((l) => (l.id === id ? { ...l, ...p } : l)) }));
  const remove = (id: string) => setModel((m) => markQuickEdited({ ...m, costs: m.costs.filter((l) => l.id !== id) }));
  const add = () => {
    const id = crypto.randomUUID();
    setModel((m) => markQuickEdited({ ...m, costs: [...m.costs, { id, label: c.newCost, amount: 0, per: 'company' }] }));
    setEditing(id);
  };

  return (
    <div>
      {model.costs.map((l) => (
        <div key={l.id}>
          <Row
            label={l.label || '–'}
            sub={unitLabel[l.per]}
            value={(
              <span className="inline-flex items-center gap-1">
                {l.per === 'pctOfSalary' ? `${l.amount.toLocaleString(locale, { maximumFractionDigits: 2 })} %` : formatCurrencyShort(l.amount)}
                <IconButton label={editing === l.id ? c.done : c.edit} onClick={() => setEditing(editing === l.id ? null : l.id)}><Pencil /></IconButton>
              </span>
            )}
          />
          {editing === l.id && (
            <div className="mb-3 rounded-[8px] px-3.5 py-3 space-y-4" style={{ background: 'var(--surface-2)' }}>
              <TextRow label={c.fieldLabel} value={l.label} onCommit={(v) => patch(l.id, { label: v })} />
              <div className="flex flex-wrap items-end gap-4">
                <SegmentedControl<CostLinePer>
                  ariaLabel={c.fieldPer}
                  value={l.per}
                  onChange={(per) => patch(l.id, { per })}
                  items={[
                    { value: 'company', label: perLabel.company },
                    { value: 'head', label: perLabel.head },
                    { value: 'pctOfSalary', label: perLabel.pctOfSalary },
                  ]}
                />
              </div>
              <NumberRow
                label={c.fieldAmount}
                value={l.amount}
                onCommit={(v) => patch(l.id, { amount: Math.max(0, v) })}
                suffix={unitLabel[l.per]}
              />
              {l.per !== 'company' && (
                <Gives>{c.givesPrefix} {fill(c.givesLine, { total: <GivesNum>{formatCurrencyShort(result.lines.find((x) => x.id === l.id)?.total ?? 0)}</GivesNum> })}</Gives>
              )}
              <div className="flex justify-between gap-2">
                <Button size="sm" variant="danger" leadingIcon={<Trash2 />} onClick={() => { remove(l.id); setEditing(null); }}>{c.remove}</Button>
                <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>{c.done}</Button>
              </div>
            </div>
          )}
        </div>
      ))}
      {/* Not a line of the model, but part of the sum below. */}
      {result.lines.filter((l) => l.id === HIRE_COST_ID).map((l) => <Row key={l.id} label={c.hire.onceLine} value={formatCurrencyShort(l.total)} muted />)}
      <div className="py-2"><AddButton onClick={add}>{c.addCost}</AddButton></div>
    </div>
  );
}
