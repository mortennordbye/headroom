import { useFinance } from '../../context/FinanceContext';
import type { GuideEdit, GuideRow, GuideVerdict } from '../../lib/company/companyFlow';
import { useBlockNav } from './companyBlockNav';
import { BlockChip } from './CompanyBlocks';
import { useCompanyFormat } from './companyFormat';
import { Button } from '../ui/Button';

/** Where each input is edited: the block, and the field in it. */
const EDIT_TARGET: Record<GuideEdit, [string, string?]> = {
  people: ['people'],
  hoursSick: ['hours', 'sick'],
  hoursInternal: ['hours', 'internal'],
  hoursHoliday: ['hours', 'holidayDays'],
  costs: ['costs'],
  costsBonus: ['costs', 'bonus'],
  costsMarkup: ['costs', 'markup'],
  ownersPayout: ['owners', 'payout'],
};

const VERDICT_TONE: Record<GuideVerdict, 'positive' | 'warning' | undefined> = {
  typical: 'positive', low: 'warning', high: 'warning', yours: undefined, law: undefined,
};

/** Every input of the company model with what is normal and what a small step does (companyFlow.guessGuide). */
export function CompanyGuessGuide({ rows }: { rows: GuideRow[] }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();
  const nav = useBlockNav();

  const round1000 = (v: number) => Math.round(v / 1000) * 1000;
  // A band's low end without its unit; the high end carries it.
  const bare = (row: GuideRow, v: number) => (row.unit === 'kr' ? f.nf(round1000(v)) : row.unit === 'krPerHour' ? f.nf(v) : f.short(v));
  const show = (row: GuideRow, v: number) => {
    switch (row.unit) {
      case 'krPerHour': return f.perHour(v);
      case 'kr': return f.kr(v);
      case 'fte': return `${f.short(v)} ${c.unitFte}`;
      case 'days': return f.short(v);
      default: return `${f.short(v)} %`;
    }
  };

  return (
    <div>
      <p className="text-[12px] mb-4" style={{ color: 'var(--text-3)' }}>{c.guideIntro}</p>
      <div className="divide-y" style={{ borderColor: 'var(--border)' }} data-testid="guess-guide">
        {rows.map((row) => {
          const text = c.guideRows[row.key];
          const target = row.edit ? EDIT_TARGET[row.edit] : null;
          return (
            <div key={row.key} data-guide-row={row.key} className="py-3 grid grid-cols-1 md:grid-cols-[minmax(0,1.3fr)_minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1.3fr)_5.5rem] gap-x-4 gap-y-2 items-start" style={{ borderColor: 'var(--border)' }}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>{text.name}</span>
                  <BlockChip>{c.guideSources[row.source]}</BlockChip>
                </div>
                <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>{row.commission ? c.guideSalaryCommission : text.what}</p>
              </div>
              <div className="font-mono tabular-nums">
                <div className="text-[16px] font-semibold" style={{ color: 'var(--text-1)' }}>{show(row, row.value)}</div>
                {row.key === 'billable' && (
                  <div className="text-[11px]" style={{ color: 'var(--text-3)' }}>{c.guideBenchCounted.replace('{v}', f.short(row.compared))}</div>
                )}
              </div>
              <div>{row.band && <RangeBar row={row} caption={c.guideBand.replace('{lo}', bare(row, row.band[0])).replace('{hi}', row.unit === 'kr' ? f.kr(round1000(row.band[1])) : show(row, row.band[1]))} />}</div>
              <div className="min-w-0">
                <BlockChip tone={VERDICT_TONE[row.verdict]}>{c.guideVerdicts[row.verdict]}</BlockChip>
                <p className="mt-1 text-[12px]" style={{ color: 'var(--text-2)' }}>{text.rule}</p>
                {row.nudge && text.step && (
                  <p className="mt-1 text-[12px] font-mono" style={{ color: 'var(--text-3)' }}>
                    {c.guideNudge.replace('{step}', text.step).replace('{delta}', f.signed(Math.round(row.nudge.ebitDelta / 1000) * 1000, f.kr))}
                  </p>
                )}
                {row.commission && row.nudge && <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.guideCommission}</p>}
                {row.key === 'payout' && <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.guideNoEffect}</p>}
                {row.key === 'pension' && <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>{c.guideSettingsHint}</p>}
              </div>
              <div>
                {target && (
                  <Button size="sm" variant="secondary" aria-label={c.guideEditAria.replace('{name}', text.name)} onClick={() => nav?.reveal(target[0], target[1])}>
                    {c.guideEdit}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The typical band on a short track, with a dot for the compared value. */
function RangeBar({ row, caption }: { row: GuideRow; caption: string }) {
  const [lo, hi] = row.band!;
  const pad = Math.max((hi - lo) * 0.6, Math.abs(hi) * 0.05, 1e-6);
  const min = Math.min(lo - pad, row.compared);
  const max = Math.max(hi + pad, row.compared);
  const x = (v: number) => (max > min ? (v - min) / (max - min) * 100 : 50);
  const off = row.verdict === 'low' || row.verdict === 'high';
  return (
    <div>
      <div className="relative h-3 rounded-full" style={{ background: 'var(--surface-3)' }}>
        <div className="absolute top-0 h-3 rounded-full" style={{ left: `${x(lo)}%`, width: `${x(hi) - x(lo)}%`, background: 'var(--accent-bg)', border: '1px solid var(--accent)' }} />
        <div className="absolute top-1/2 w-3 h-3 rounded-full -translate-x-1/2 -translate-y-1/2 border-2"
          style={{ left: `${x(row.compared)}%`, background: off ? 'var(--brass)' : 'var(--accent)', borderColor: 'var(--bg-2)' }} />
      </div>
      <div className="mt-1 text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{caption}</div>
    </div>
  );
}
