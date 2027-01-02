import { useFinance } from '../../context/FinanceContext';
import type { CompanyModel } from '../../lib/company/companyCost';
import { hireInUse } from '../../lib/company/companyHire';
import { blockNo, fill, useBlockNav } from './companyBlockNav';
import { useScenarioText } from './companyScenarioText';

/** "Scenario på: …" with a link to the "Hva om" block, where the figures are not the baseline. Nothing at the baseline. */
export function CompanyScenarioStrip({ model, year }: { model: CompanyModel; year: number }) {
  const { t } = useFinance();
  const s = t.companyModel.scenarios;
  const nav = useBlockNav();
  const on = useScenarioText().active(model, year);
  if (!on.length) return null;
  return (
    <div
      data-testid="scenario-strip"
      className="mb-4 rounded-[8px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]"
      style={{ background: 'var(--warning-bg)', color: 'var(--text-1)' }}
    >
      <span>
        {fill(s.strip, { name: <b>{on[0].name}</b>, what: on[0].what })}
        {on[1] && <>{t.companyModel.hire.and}<b>{on[1].name}</b> ({on[1].what})</>}
      </span>
      <button type="button" className="underline-offset-2 hover:underline" style={{ color: 'var(--text-2)' }} onClick={() => nav?.reveal('whatIf')}>
        {s.stripChange.replace('{n}', String(blockNo('whatIf')))}
      </button>
    </div>
  );
}

/** For the blocks that judge the figures as saved (the guess guide, your own pay) while the client loss or a new hire is on. */
export function WhatIfNotHere({ model, year }: { model: CompanyModel; year: number }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const text = [model.clientLoss?.active && c.scenarios.lossNotHere, hireInUse(model.hire, model.groups, year) && c.hire.notHere].filter(Boolean).join(' ');
  return text ? <p className="mb-4 text-[12px]" style={{ color: 'var(--brass)' }}>{text}</p> : null;
}
