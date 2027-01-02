import { useFinance } from '../../context/FinanceContext';
import { NEUTRAL_LEVERS, type CompanyLevers, type CompanyModel } from '../../lib/company/companyCost';
import type { CompanyClientLoss } from '../../lib/company/companyClientLoss';
import { hireInUse } from '../../lib/company/companyHire';
import { activeScenario, SCENARIO_LEVERS, type CompanyScenarioKey } from '../../lib/company/companyScenarios';
import { useCompanyFormat } from './companyFormat';

/** The levers a ready scenario moves, in the order the page names them. */
const LEVER_ORDER: Partial<Record<CompanyScenarioKey, (keyof CompanyLevers)[]>> = {
  quietMarket: ['utilizationPp', 'ratePct', 'realizationPp'],
  costlierPeople: ['salaryPct', 'ratePct'],
  goodYear: ['utilizationPp', 'ratePct', 'salaryPct'],
};
const LEVER_KEYS = Object.keys(NEUTRAL_LEVERS) as (keyof CompanyLevers)[];

export const leversMoved = (levers: CompanyLevers) => LEVER_KEYS.some((k) => levers[k] !== 0);

/** The scenarios in words: what each one does, and which one is on. */
export function useScenarioText() {
  const { t } = useFinance();
  const s = t.companyModel.scenarios;
  const { nf, short, month, signed } = useCompanyFormat();

  const levers = (values: CompanyLevers, order = LEVER_KEYS) =>
    order.filter((k) => values[k] !== 0).map((k) => s.levers[k].replace('{v}', signed(values[k], nf))).join(' · ');
  const leversText = (key: CompanyScenarioKey) => levers(SCENARIO_LEVERS[key], LEVER_ORDER[key]);

  const lossPeriod = (loss: CompanyClientLoss) => {
    const last = Math.min(12, loss.fromMonth + loss.months - 1);
    if (loss.months === 0) return s.stripLossNone;
    return (last === loss.fromMonth ? s.stripLossOne : s.stripLoss)
      .replace('{pct}', short(loss.sharePct)).replace('{from}', month(loss.fromMonth)).replace('{to}', month(last));
  };

  const scenarioOn = (model: CompanyModel): { name: string; what: string } | null => {
    const key = activeScenario(model);
    if (key === 'baseline') return null;
    if (key === null) return { name: s.ownLevers, what: levers(model.levers) };
    if (key !== 'clientLoss' || !model.clientLoss) return { name: s.names[key], what: leversText(key) };
    return { name: s.names[key], what: lossPeriod(model.clientLoss) + (leversMoved(model.levers) ? s.andOwnLevers : '') };
  };

  /** What is on in the model year, with what it does: the scenario or your own levers, and the new hire. Empty at the baseline. */
  const active = (model: CompanyModel, year: number): { name: string; what: string }[] => {
    const scenario = scenarioOn(model);
    const h = hireInUse(model.hire, model.groups, year);
    return [
      ...(scenario ? [scenario] : []),
      ...(h ? [{
        name: t.companyModel.hire.title,
        what: t.companyModel.hire.strip.replace('{n}', short(h.hire.count)).replace('{group}', h.group.name || '–').replace('{month}', month(h.hire.fromMonth)),
      }] : []),
    ];
  };

  return { leversText, active };
}
