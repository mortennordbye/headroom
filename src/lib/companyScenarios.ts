/**
 * The ready scenarios of "Hva om". Three of them only set the levers (estimates
 * from the approved plan, not statistics); "Mister største kunde" is its own
 * input beside them. Nothing here changes the groups.
 */
import { calcCompany, whatIfOf, NEUTRAL_LEVERS, type CompanyContext, type CompanyLevers, type CompanyModel } from './companyCost';
import { DEFAULT_CLIENT_LOSS } from './companyClientLoss';

export type CompanyScenarioKey = 'baseline' | 'quietMarket' | 'costlierPeople' | 'goodYear' | 'clientLoss';

/** The levers each choice sets, in the order of the page. */
export const SCENARIO_LEVERS: Record<CompanyScenarioKey, CompanyLevers> = {
  baseline: NEUTRAL_LEVERS,
  quietMarket: { ...NEUTRAL_LEVERS, utilizationPp: -8, ratePct: -3, realizationPp: -2 },
  costlierPeople: { ...NEUTRAL_LEVERS, salaryPct: 6, ratePct: 2 },
  goodYear: { ...NEUTRAL_LEVERS, utilizationPp: 4, ratePct: 3, salaryPct: 2 },
  clientLoss: NEUTRAL_LEVERS,
};
export const SCENARIO_KEYS = Object.keys(SCENARIO_LEVERS) as CompanyScenarioKey[];
const LEVER_KEYS = Object.keys(NEUTRAL_LEVERS) as (keyof CompanyLevers)[];

/**
 * The choice that is on now. It is read from the model, not stored beside it: the
 * client loss while it is active (the levers may move with it), else the choice
 * with exactly these levers, else null (levers of your own).
 */
export function activeScenario(model: CompanyModel): CompanyScenarioKey | null {
  if (model.clientLoss?.active) return 'clientLoss';
  return SCENARIO_KEYS.find((k) => LEVER_KEYS.every((l) => SCENARIO_LEVERS[k][l] === model.levers[l])) ?? null;
}

/** The model with a scenario chosen: its levers, and the client loss on or off. The loss fields are kept. */
export function chooseScenario(model: CompanyModel, key: CompanyScenarioKey): CompanyModel {
  const loss = model.clientLoss ?? (key === 'clientLoss' ? DEFAULT_CLIENT_LOSS : undefined);
  return {
    ...model,
    levers: { ...SCENARIO_LEVERS[key] },
    ...(loss ? { clientLoss: { ...loss, active: key === 'clientLoss' } } : {}),
  };
}

export interface CompanyScenarioResult {
  key: CompanyScenarioKey;
  active: boolean;
  levers: CompanyLevers;
  ebit: number;
  /** Against the baseline (levers at 0, no client loss). */
  change: number;
}

/** The operating result of every scenario, without a new hire, so the list compares as before. The active one is the model as it is now, so also with levers moved beside the client loss. */
export function companyScenarios(model: CompanyModel, ctx: CompanyContext): CompanyScenarioResult[] {
  const on = activeScenario(model);
  const baseline = calcCompany(model, ctx, NEUTRAL_LEVERS).ebit;
  return SCENARIO_KEYS.map((key) => {
    const m = key === on ? model : chooseScenario(model, key);
    const ebit = calcCompany(m, ctx, { ...whatIfOf(m), hire: undefined }).ebit;
    return { key, active: key === on, levers: m.levers, ebit, change: ebit - baseline };
  });
}
