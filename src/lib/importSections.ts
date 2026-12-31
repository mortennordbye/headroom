// Selective restore: partition every persisted payload key into the four
// sections the import preview already shows (matching `summarizeExport`), so a
// user can restore just some of them. The partition MUST cover every
// `PersistedKey` exactly once, or a restore would silently drop or duplicate a
// field — `importSections.test.ts` asserts exactly that against the registry.
import type { ExportPayload } from '../context/FinanceContext';
import type { PersistedKey } from './payloadRegistry';
import type { Touched } from './provenance';

export type ImportSectionKey = 'incomeWork' | 'budget' | 'assetsDebt' | 'included';

/** Section order shown in the UI (mirrors `summarizeExport`). */
export const IMPORT_SECTIONS: ImportSectionKey[] = ['incomeWork', 'budget', 'assetsDebt', 'included'];

// Which persisted keys each section carries. Related keys are grouped together
// (e.g. the ledger's transactions travel with their bank ids / account labels /
// category+label rules) so a partial restore never leaves a half-applied section
// — a relabelling rule without its transactions, or transactions without the
// soft-deletes that keep a re-sync from resurrecting them.
export const IMPORT_SECTION_KEYS: Record<ImportSectionKey, PersistedKey[]> = {
  incomeWork: [
    'income', 'monthlyIncomes', 'payslips',
    'jobs', 'salaries', 'bonuses', 'overtime', 'hoursSnapshots', 'billedHours', 'taxCard', 'skatteetaten',
  ],
  budget: [
    'fixedExpenses', 'savings', 'savingsMonthOverrides', 'dailyTransactions', 'deletedBankIds', 'deletedBankTombstones',
    'accountLabels', 'categoryRules', 'labelRules', 'transferRules', 'outlayRules', 'categoryBudgets', 'recurringTemplates',
  ],
  assetsDebt: [
    'debts', 'netWorthHistory', 'netWorthHistoryDeductions', 'balanceSnapshots', 'goals', 'savingsAllocations', 'residences', 'secondHomeScenarios',
    'boligAssumptions', 'holdings', 'companies',
  ],
  included: [
    'assets', 'pension', 'loan', 'housingMode', 'homeowner', 'transition',
    'employerCostConfig', 'billingConfig', 'companyModel',
    'lang', 'savingsTargetPercent', 'growthReturnRate', 'forecastAssumptions', 'houseGrowthRate',
    'cashGrowthRate', 'cryptoGrowthRate', 'displayCurrency', 'nokToUsd',
    'customCurrencyCode', 'customCurrencyRate', 'region', 'customTaxRatePct',
    'hiddenNavItems', 'onboardingCompleted', 'assumptionsNudgeDismissed',
    'incomeReminderDismissedMonth', 'conservativeNudgeDismissedMonth', 'payday', 'reminders', 'aiContext', 'profile',
    'capacityOverrides', 'employerSalaryOverride',
    'dismissedLinkSuggestions', 'dismissedRecurringSuggestions', 'transferHintDismissed',
    'automationEnabled', 'projectionIncludeGrowth', 'touched',
  ],
};

// The section a touched path belongs to, by its first segment (a persisted key).
const sectionOfPath = (path: string): ImportSectionKey =>
  IMPORT_SECTIONS.find(s => (IMPORT_SECTION_KEYS[s] as string[]).includes(path.split('.')[0])) ?? 'included';

/**
 * Reduce an import payload to only the keys of the selected sections. Unselected
 * sections' keys are omitted entirely, so `applyPayload` (import mode, which only
 * applies keys that are present) leaves that data untouched.
 *
 * `touched` spans the sections: it takes the imported paths of the selected
 * sections and keeps `currentTouched`'s paths of the others.
 */
export function filterPayloadToSections(
  payload: Partial<ExportPayload>,
  selected: Set<ImportSectionKey>,
  currentTouched: Touched = {},
): Partial<ExportPayload> {
  const keep = new Set<string>();
  for (const section of IMPORT_SECTIONS) {
    if (selected.has(section)) for (const k of IMPORT_SECTION_KEYS[section]) keep.add(k);
  }
  const out: Partial<ExportPayload> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (keep.has(k) && k !== 'touched') (out as Record<string, unknown>)[k] = v;
  }
  if (payload.touched !== undefined && selected.size > 0) {
    const pick = (t: Touched, inSelected: boolean) =>
      Object.entries(t).filter(([path]) => selected.has(sectionOfPath(path)) === inSelected);
    out.touched = Object.fromEntries([...pick(currentTouched, false), ...pick(payload.touched, true)]);
  }
  return out;
}

/** Persisted keys a payload actually carries within a given section (for counts). */
export function sectionKeysPresent(payload: Partial<ExportPayload>, section: ImportSectionKey): PersistedKey[] {
  return IMPORT_SECTION_KEYS[section].filter(k => payload[k] !== undefined);
}
