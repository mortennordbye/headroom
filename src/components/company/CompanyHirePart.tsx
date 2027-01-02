import { useMemo, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useFinance } from '../../context/FinanceContext';
import { onCommission, whatIfOf, type CompanyContext, type CompanyModel } from '../../lib/company/companyCost';
import { companyCash, type CompanyCashYear } from '../../lib/company/companyCash';
import { clampHireField, firstHireGroup, hireProblem, rampShare, DEFAULT_HIRE, type CompanyHire } from '../../lib/company/companyHire';
import { companyHireResult, type CompanyHireResult } from '../../lib/company/companyHireResult';
import { Gives, GivesNum } from './CompanyBlocks';
import { HireChart } from './CompanyModelCharts';
import { MonthField, SelectField } from './CompanyMonthField';
import { blockNo, fill } from './companyBlockNav';
import { useCompanyFormat } from './companyFormat';
import { Stat } from './companyPieces';
import { NumberRow } from '../ui/NumberRow';
import { SectionLabel } from '../ui/SectionLabel';
import { SegmentedControl } from '../ui/SegmentedControl';

/** Above this many months of start-up the steps are told, not listed. */
const LISTED_STEPS = 4;

/** "Ny ansettelse" in the "Hva om" block: what a hire costs before it pays off. On, it counts on the whole page. */
export function CompanyHirePart({ model, setModel, ctx, cash }: {
  model: CompanyModel;
  setModel: Dispatch<SetStateAction<CompanyModel>>;
  ctx: CompanyContext;
  /** The bank as it is now, with the hire. */
  cash: CompanyCashYear;
}) {
  const { t } = useFinance();
  const c = t.companyModel.hire;
  const s = t.companyModel.scenarios;
  const { nf, month } = useCompanyFormat();
  const { hire } = model;
  const problem = hireProblem(hire, model.groups, ctx.year);
  const groups = model.groups.filter((g) => g.kind === 'delivery');
  const on = hire?.active === true && problem !== 'year' && groups.length > 0;
  const group = groups.find((g) => g.id === hire?.groupId);
  const result = useMemo(() => companyHireResult(model, ctx), [model, ctx]);

  const patch = (p: Partial<CompanyHire>) => setModel((m) => (m.hire ? { ...m, hire: { ...m.hire, ...p } } : m));
  const field = (key: Parameters<typeof clampHireField>[0]) => (v: number) => patch({ [key]: clampHireField(key, v) });
  // Turned on, it is for the year the model shows, and in a group that is there.
  const turnOn = () => setModel((m) => {
    const groupId = m.groups.some((g) => g.kind === 'delivery' && g.id === m.hire?.groupId) ? m.hire?.groupId : firstHireGroup(m);
    return groupId ? { ...m, hire: { ...DEFAULT_HIRE, ...m.hire, groupId, year: ctx.year, active: true } } : m;
  });

  const rampText = !hire || hire.rampMonths === 0 ? c.rampNone
    : hire.rampMonths > LISTED_STEPS ? c.rampLong.replace('{n}', String(hire.rampMonths))
      : c.rampSteps.replace('{steps}', Array.from({ length: hire.rampMonths }, (_, k) => c.rampStep.replace('{v}', nf(rampShare(hire, k) * 100))).join(', '));

  return (
    <div className="mb-6" data-testid="company-hire">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
        <SectionLabel>{c.title}</SectionLabel>
        <SegmentedControl<'off' | 'on'>
          ariaLabel={c.title}
          value={on ? 'on' : 'off'}
          onChange={(v) => (v === 'on' ? turnOn() : patch({ active: false }))}
          items={[{ value: 'off', label: c.off }, { value: 'on', label: c.on, disabled: groups.length === 0 }]}
        />
      </div>
      <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.intro}</p>
      {hire && problem === 'year' && (
        <p className="mt-2 text-[12px]" style={{ color: 'var(--brass)' }}>
          {c.otherYear.replace('{month}', month(hire.fromMonth)).replace('{year}', String(hire.year)).replaceAll('{now}', String(ctx.year))}
        </p>
      )}
      {groups.length === 0 && <p className="mt-2 text-[12px]" style={{ color: 'var(--brass)' }}>{c.noGroups.replace('{n}', String(blockNo('people')))}</p>}
      {on && hire && (
        <>
          <div role="group" aria-label={c.title} className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <SelectField
              label={c.group} value={group?.id ?? ''} onChange={(groupId) => patch({ groupId })}
              options={[...(group ? [] : [{ value: '', label: c.pickGroup, disabled: true }]), ...groups.map((g) => ({ value: g.id, label: g.name || '–' }))]}
            />
            <NumberRow label={c.count} suffix={c.unitPeople} value={hire.count} onCommit={field('count')} />
            <MonthField label={s.fieldFrom} value={hire.fromMonth} onChange={field('fromMonth')} />
            <NumberRow label={c.ramp} suffix={s.unitMonths} value={hire.rampMonths} onCommit={field('rampMonths')} />
            <NumberRow label={c.once} suffix={c.unitOnce} value={hire.onceEach} onCommit={field('onceEach')} />
          </div>
          {group && hire.count > 0
            ? <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>
                {rampText} {onCommission(group) ? c.likeGroupCommission : c.likeGroup}{onCommission(group) && hire.rampMonths > 0 && ` ${c.commissionStart}`}
              </p>
            : <p className="mt-3 text-[12px]" style={{ color: 'var(--brass)' }}>{group ? c.nobody : c.noGroup}</p>}
          {result && <HireResult model={model} ctx={ctx} cash={cash} result={result} />}
        </>
      )}
    </div>
  );
}

function HireResult({ model, ctx, cash, result: r }: { model: CompanyModel; ctx: CompanyContext; cash: CompanyCashYear; result: CompanyHireResult }) {
  const { t } = useFinance();
  const c = t.companyModel.hire;
  const { kr, amount, month, signed } = useCompanyFormat();
  const without = useMemo(() => companyCash(model, ctx, { ...whatIfOf(model), hire: undefined }), [model, ctx]);
  const low = cash.lowest.balance;
  // A month outside the model year has its year.
  const when = (m: { year: number; month: number }) => (m.year === ctx.year ? month(m.month) : `${month(m.month)} ${m.year}`);
  const num = (v: string): ReactNode => <GivesNum>{v}</GivesNum>;
  const back = r.payBack && `${month(r.payBack.month)} ${r.payBack.year}`;
  const change = Math.abs(r.change) < 0.5 ? 0 : r.change;
  const nextYear = signed(Math.abs(r.nextYear) < 0.5 ? 0 : r.nextYear, amount);

  return (
    <>
      <div className="mt-5 mb-3 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat
          label={c.outlay} value={kr(r.outlay?.amount ?? 0)} color={r.outlay ? 'var(--brass)' : undefined}
          sub={r.outlay ? c.outlaySub.replace('{month}', when(r.outlay)) : c.outlayNone}
        />
        <Stat
          label={c.payBack} value={back ?? c.never} color={back ? undefined : 'var(--negative)'}
          sub={!r.payBack ? c.neverSub : r.payBack.after === 1 ? c.payBackSubOne : c.payBackSub.replace('{n}', String(r.payBack.after))}
        />
        <Stat
          label={c.ebit.replace('{year}', String(ctx.year))} value={change === 0 ? kr(0) : signed(change, kr)}
          color={change < 0 ? 'var(--negative)' : change > 0 ? 'var(--positive)' : undefined} sub={c.ebitSub.replace('{v}', kr(r.ebit))}
        />
        <Stat
          label={c.balance.replace('{year}', String(ctx.year))} value={kr(low)} color={low < 0 ? 'var(--negative)' : cash.missing > 0 ? 'var(--brass)' : 'var(--positive)'}
          sub={c.balanceSub.replace('{month}', month(cash.lowest.month)).replace('{v}', kr(without.lowest.balance).replace(/ /g, '\u00a0'))}
        />
      </div>
      <p className="mb-5 text-[12px]" style={{ color: 'var(--text-3)' }}>
        {c.outlayNote} {(r.outlay && r.outlay.year > ctx.year ? c.outlayLater.replace('{month}', when(r.outlay)) : c.outlaySee).replace('{year}', String(ctx.year))}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <SectionLabel>{c.chart}</SectionLabel>
        <span className="text-[11px]" style={{ color: 'var(--text-2)' }}>{c.chartSub.replace('{month}', month(r.hire.fromMonth))}</span>
      </div>
      <HireChart result={r} />
      <Gives>
        {t.companyModel.givesPrefix} {fill(back ? c.gives : c.givesNever, { month: num(back ?? ''), year: String(ctx.year + 1), v: num(nextYear) })}
      </Gives>
    </>
  );
}
