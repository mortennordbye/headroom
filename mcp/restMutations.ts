// Pure builders for the last UI edits the MCP mirrors: residences, second-home
// scenarios, the borrowing-check inputs, transaction templates, the transaction
// log's bulk actions, removing an old bank account's rows, the budget
// suggestions, the balance check and the reminders. Same contract as
// mcp/mutations.ts: the blob is a clone the builder may change in place, and the
// result is the before/after diff. Every builder touches one top-level key,
// except confirmBalances (`touched` and the mortgage's balance month) and the
// two that delete transactions: like deleteTransaction they also
// record bank-imported rows in `deletedBankIds` and `deletedBankTombstones`,
// and removeAccountData also drops the account's name from `accountLabels`, as
// FinanceContext.removeAccountData does. completeMove touches every slice that
// describes the current home, as FinanceContext.completeMove does.

import type {
  ExportPayload, Residence, PropertyType, DwellingType, TransactionTemplate, DailyTransaction,
} from '../src/context/FinanceContext';
import {
  DEFAULT_SECOND_HOME_SCENARIO, DEFAULT_BOLIG_ASSUMPTIONS, HOME_USE_MAX, type SecondHomeScenario, type SecondHomeStrategy, type BoligAssumptions,
} from '../src/lib/secondHome';
import { normalizeMonthOrDay } from '../src/lib/dateInput';
import { addDeletedBankTombstones } from '../src/lib/bankDedup';
import { makeId } from '../src/lib/savingsMigration';
import { DEFAULT_LOAN, DEFAULT_TRANSITION } from '../src/lib/appDefaults';
import type { LoanType } from '../src/lib/calculations';
import { osloMonthKey } from '../src/lib/date';
import { movedFollowers, planMove, refinancedLoanInterest, savingsAdjustment, type MoveError, type MoveInput } from '../src/lib/move';
import { translations } from '../src/i18n/translations';
import type { CategoryKey } from '../src/lib/categories';
import { netWorth } from './derive';
import { recategorizeAuto, type RecategorizeChange } from '../src/lib/categorize';
import type { BalanceAge } from '../src/lib/balanceStaleness';
import { touchPaths } from '../src/lib/provenance';
import { reminderInputs } from '../src/lib/reminderPush';
import {
  ALLOWED_WHEN, DEFAULT_SETTINGS, N_RANGE, WHEN_DEFAULT_N, reminderStatus, wallDay,
  type ReminderId, type ReminderSetting, type RemindersState, type Wall,
} from '../src/lib/reminders';
import { isValidYearMonthDay } from '../src/lib/validators';
import { diff, type FieldChange } from './util';
import { removeById, rowChanges, setFollowers, setOpt } from './mutations';

// ── Residences (Bolig page: «Boligen din» and the home history) ─────────────

export const PROPERTY_TYPES: readonly PropertyType[] = ['selveier', 'borettslag', 'aksjeleilighet', 'other'];
export const DWELLING_TYPES: readonly DwellingType[] = ['leilighet', 'enebolig', 'rekkehus', 'tomannsbolig', 'hytte', 'other'];

/** The residence editor's fields. null (or '') clears an optional field. */
export interface ResidenceFields {
  address?: string;
  propertyType?: PropertyType;
  dwellingType?: DwellingType;
  rooms?: number | null;
  sizeSqm?: number | null;
  postalCode?: string | null;
  purchasePrice?: number | null;
  purchaseCosts?: number | null;
  jointDebtShare?: number | null;
  moveInDate?: string | null;
  moveOutDate?: string | null;
  salePrice?: number | null;
  notes?: string | null;
}

const RESIDENCE_NUMBERS = ['rooms', 'sizeSqm', 'purchasePrice', 'purchaseCosts', 'jointDebtShare'] as const;

/** A date as the editor reads it: 'YYYY-MM' or 'YYYY-MM-DD' (also d.m.yyyy), '' when blank. */
function residenceDate(key: string, value: string | null | undefined): string {
  const out = normalizeMonthOrDay(value ?? '', 'day');
  if (out === null) throw new Error(`${key} must be a date (YYYY-MM or YYYY-MM-DD)`);
  return out;
}

/**
 * Build the residence the editor (ResidenceHistory's useResidenceEditor) saves:
 * the address is required and trimmed, a new one is a «leilighet» and
 * «selveier» unless given, dates are normalized, blank fields are dropped, and
 * a sale price needs a move-out date (no move-out = the current home, stored as
 * moveOutDate null): a sale price given without one is refused, and clearing
 * the move-out date drops the stored price.
 */
function buildResidence(id: string, prev: Residence | undefined, f: ResidenceFields): Residence {
  const pick = <K extends keyof ResidenceFields>(k: K) => (f[k] !== undefined ? f[k] : prev?.[k as keyof Residence]) as ResidenceFields[K];
  const address = (pick('address') ?? '').trim();
  if (!address) throw new Error('address must not be blank');
  const out: Residence = {
    id,
    address,
    propertyType: pick('propertyType') ?? 'selveier',
    dwellingType: pick('dwellingType') ?? 'leilighet',
  };
  for (const k of RESIDENCE_NUMBERS) {
    const v = pick(k);
    if (v == null) continue;
    if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be 0 or more`);
    out[k] = v;
  }
  const postalCode = (pick('postalCode') ?? '').trim();
  if (postalCode) out.postalCode = postalCode;
  const moveIn = residenceDate('moveInDate', pick('moveInDate'));
  const moveOut = residenceDate('moveOutDate', pick('moveOutDate'));
  if (moveIn) out.moveInDate = moveIn;
  out.moveOutDate = moveOut || null;
  const sale = pick('salePrice');
  if (sale != null && (!Number.isFinite(sale) || sale < 0)) throw new Error('salePrice must be 0 or more');
  if (f.salePrice != null && !moveOut) throw new Error('salePrice needs a moveOutDate: only a home you moved out of has a sale price');
  out.salePrice = moveOut ? (sale ?? null) : null;
  const notes = (pick('notes') ?? '').trim();
  if (notes) out.notes = notes;
  return out;
}

export function addResidence(blob: ExportPayload, args: ResidenceFields, id = makeId('res')): FieldChange[] {
  const r = buildResidence(id, undefined, args);
  blob.residences = [...(blob.residences ?? []), r];
  return [diff(`residences[${id}]`, null, r)];
}

/** Change a residence; only the given fields change, the rest are kept. */
export function updateResidence(blob: ExportPayload, args: ResidenceFields & { id: string }): FieldChange[] {
  const { id, ...fields } = args;
  const list = [...(blob.residences ?? [])];
  const idx = list.findIndex((r) => r.id === id);
  if (idx === -1) throw new Error(`no residence with id "${id}"`);
  if (!Object.values(fields).some((v) => v !== undefined)) throw new Error('no residence fields provided');
  const before = list[idx];
  const after = buildResidence(id, before, fields);
  list[idx] = after;
  blob.residences = list;
  return rowChanges('residences', id, before, after);
}

export function deleteResidence(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.residences ?? [], args.id, 'residences', 'residence');
  blob.residences = list;
  return changes;
}

const MOVE_ERRORS: Record<MoveError, string> = {
  noHome: 'no such home to sell: soldId must be a home without a move-out date (get_housing view residences). If the home being sold is not in the history, create it first with edit_residences action create',
  whichHome: 'soldId is required: several homes have no move-out date, or none has. Ask the user which home is sold (get_housing view residences). If it is not in the history, create it first with edit_residences action create',
  closedSale: 'that home already has a move-out date or sale price, and a move does not change them: give the stored ones (salePrice null keeps the stored price), or create the home being sold if it is another one',
  address: 'address must not be blank',
  sameHome: 'the new home has the address of the home being sold: this move is already recorded, or soldId is the wrong home',
  date: 'moveOutDate and moveInDate must be dates (YYYY-MM or YYYY-MM-DD)',
  future: 'moveOutDate and moveInDate cannot be after this month: complete the move once it has happened',
  dateOrder: 'moveOutDate is before the sold home was taken over',
  salePrice: 'salePrice must be 0 or more, or null when unknown',
  purchasePrice: 'purchasePrice must be more than 0',
  loan: 'loanAmount must be 0 or more',
  priorInterest: 'priorLoanInterest must be 0 or more',
  notCurrent: 'another home without a move-out date was taken over after the new one, and the app reads the last one taken over as the current home. The history is for homes the user has lived in: ask the user whether to delete the other home from it (delete_record kind residence), or to set its move-out date if they have left it',
  coOwners: 'the co-owners cannot be carried over: correct them with edit_mortgage action set_co_owners first',
};

/** The slices a move reads (src/lib/move.ts), as CompleteMoveCard passes them. */
const moveState = (blob: ExportPayload) => ({
  residences: blob.residences, assets: blob.assets, homeowner: blob.homeowner, transition: blob.transition ?? DEFAULT_TRANSITION,
  loan: { ...DEFAULT_LOAN, ...blob.loan }, snapshots: blob.balanceSnapshots, profile: blob.profile, region: blob.region,
});

/** For the result of a start month set to this year (called before the write): what the old
 *  terms give for the interest until then, which the page asks the user to confirm. */
export function refinancingNote(
  blob: ExportPayload, args: { startDate?: string; priorLoanInterest?: number | null }, monthKey = osloMonthKey(),
): string | undefined {
  if (args.startDate === undefined || args.priorLoanInterest !== undefined) return undefined;
  const suggested = refinancedLoanInterest(moveState(blob), args.startDate, monthKey);
  return suggested === undefined ? undefined
    : `the loan now starts this year, so the interest before it no longer counts. If the user refinanced, the stored terms before this write give about ${suggested.amount} kr deductible until then, worked out at ${suggested.ratesPct.map((r) => `${r} %`).join(' and ')} interest (wrong if the user already entered the new loan's rate): ask the user, then set it (edit_mortgage action update_mortgage priorLoanInterest; 0 = there was no loan). It is not stored.`;
}

/**
 * Complete the move planned in the transitioning mode, as the Bolig page's
 * «Fullfør flyttingen» does (planMove, FinanceContext.completeMove). Touches
 * residences, assets, transition, homeowner, housingMode and an expense that
 * follows the loan; stored snapshots
 * stay. Only in the transitioning mode, so a repeated call is refused. The
 * report has what the page's confirmation shows beside the changes.
 */
export function completeMove(
  blob: ExportPayload, args: Omit<MoveInput, 'moveInDate'> & { moveInDate?: string }, monthKey = osloMonthKey(),
): { changes: FieldChange[]; report: { changed: FieldChange[]; netWorth: { before: number; after: number }; savingsAdjustment: number | null; priorLoanInterest: number | null; warning?: string } } {
  if (blob.housingMode !== 'transitioning') {
    throw new Error('a move is completed from the housing mode "transitioning" (edit_mortgage action set_mode); after a completed move the mode is "homeowner"');
  }
  const state = moveState(blob);
  const { transition } = state;
  const name = translations[blob.lang ?? 'nb'].ownership.defaultName.replace('{n}', String((blob.assets.coOwners ?? []).length + 1));
  const plan = planMove(
    state,
    { ...args, moveInDate: args.moveInDate ?? args.moveOutDate },
    monthKey,
    { residence: makeId('res'), coOwner: { id: makeId('coo'), name } },
  );
  if (!plan.ok) throw new Error(MOVE_ERRORS[plan.error]);
  const adjustment = savingsAdjustment(state, plan, monthKey);
  const netWorthBefore = Math.round(netWorth(blob, monthKey));
  const before = (blob.residences ?? []);
  const changes: FieldChange[] = [];
  for (const r of plan.residences) {
    const old = before.find((x) => x.id === r.id);
    if (old) changes.push(...rowChanges('residences', r.id, old, r));
    else changes.push(diff(`residences[${r.id}]`, null, r));
  }
  blob.residences = plan.residences;
  const setSlice = <K extends 'assets' | 'transition' | 'homeowner'>(key: K, next: NonNullable<ExportPayload[K]>) => {
    const prev = (blob[key] ?? {}) as Record<string, unknown>;
    const after = next as object as Record<string, unknown>;
    for (const f of new Set([...Object.keys(prev), ...Object.keys(after)])) {
      if (JSON.stringify(prev[f]) !== JSON.stringify(after[f])) changes.push(diff(`${key}.${f}`, prev[f] ?? null, after[f] ?? null));
    }
    blob[key] = next;
  };
  setSlice('assets', {
    ...blob.assets, houseValue: plan.houseValue, houseDebt: plan.houseDebt,
    ...(blob.assets.coOwners || plan.coOwners.length ? { coOwners: plan.coOwners } : {}),
  });
  setSlice('transition', { ...transition, currentHouseValue: plan.houseValue });
  setSlice('homeowner', plan.homeowner);
  changes.push(...setFollowers(blob, movedFollowers(blob.fixedExpenses ?? [], plan, blob.debts ?? [], monthKey)));
  changes.push(diff('housingMode', blob.housingMode, 'homeowner'));
  blob.housingMode = 'homeowner';
  return {
    changes,
    report: { changed: changes, netWorth: { before: netWorthBefore, after: Math.round(netWorth(blob, monthKey)) }, savingsAdjustment: adjustment, priorLoanInterest: plan.homeowner.priorLoanInterest?.amount ?? null,
      ...(plan.spouseMarkLost ? { warning: 'the spouse mark is not carried over: one row now holds the share of several co-owners. If it is the spouse, mark it again (edit_mortgage action set_co_owners, spouse true).' } : {}) },
  };
}

// ── Second-home scenarios (Bolig page: «Sekundærbolig») ─────────────────────

export const SECOND_HOME_STRATEGIES: readonly SecondHomeStrategy[] = ['rent', 'brrr'];

/** The scenario's number inputs. All are 0 or more, except the yearly appreciation. */
export const SCENARIO_NUMBER_KEYS = [
  'purchasePrice', 'dokumentavgiftPct', 'tinglysingsgebyr', 'otherPurchaseCosts', 'equityShare', 'mortgageRatePct',
  'termYears', 'monthlyRent', 'vacancyPct', 'monthlyOperatingCosts', 'deductibleCostsAnnual', 'renovationCost',
  'afterRepairValue', 'refinanceLtvPct', 'arvSizeSqm', 'holdYears', 'annualAppreciationPct', 'saleAgentFeePct',
  'documentedImprovements', 'marginalWealthTaxPct', 'ownSharePct', 'letMonths', 'livedMonths', 'holidayYears',
] as const satisfies readonly (keyof SecondHomeScenario)[];
type ScenarioNumberKey = (typeof SCENARIO_NUMBER_KEYS)[number];

export type ScenarioFields = Partial<Record<Exclude<ScenarioNumberKey, 'livedMonths'>, number>>
  & Pick<Partial<SecondHomeScenario>, 'homeUse' | 'letTerm' | 'letScope' | 'wealthTaxFromBalances'> & {
  name?: string;
  strategy?: SecondHomeStrategy;
  loanType?: LoanType;
  committed?: boolean;
  arvPostalCode?: string;
  /** null = back to the start value, as the emptied field in the panel. */
  livedMonths?: number | null;
};

/** Apply the panel's inputs: the equity share is clamped to 0-1 and the postcode keeps 4 digits, as the panel does. */
function applyScenarioFields(s: SecondHomeScenario, f: ScenarioFields): void {
  if (f.name !== undefined) {
    const name = f.name.trim();
    if (!name) throw new Error('name must not be blank');
    s.name = name;
  }
  if (f.strategy !== undefined) {
    if (!SECOND_HOME_STRATEGIES.includes(f.strategy)) throw new Error(`strategy must be one of ${SECOND_HOME_STRATEGIES.join(', ')}`);
    s.strategy = f.strategy;
  }
  if (f.loanType !== undefined) s.loanType = f.loanType;
  if (f.committed !== undefined) s.committed = f.committed;
  if (f.homeUse !== undefined) s.homeUse = f.homeUse;
  if (f.letTerm !== undefined) s.letTerm = f.letTerm;
  if (f.letScope !== undefined) s.letScope = f.letScope;
  // The user's own rate is used only when the balances are not, so giving a rate turns them off.
  if (f.wealthTaxFromBalances !== undefined) s.wealthTaxFromBalances = f.wealthTaxFromBalances;
  else if (f.marginalWealthTaxPct !== undefined && s.wealthTaxFromBalances) s.wealthTaxFromBalances = false;
  if (f.arvPostalCode !== undefined) s.arvPostalCode = f.arvPostalCode.replace(/\D/g, '').slice(0, 4);
  for (const k of SCENARIO_NUMBER_KEYS) {
    const v = f[k];
    if (v === undefined) continue;
    if (v === null) { delete s.livedMonths; continue; }
    if (!Number.isFinite(v) || (k !== 'annualAppreciationPct' && v < 0)) throw new Error(`${k} must be ${k === 'annualAppreciationPct' ? 'a number' : '0 or more'}`);
    const max = (HOME_USE_MAX as Partial<Record<ScenarioNumberKey, number>>)[k];
    if (max !== undefined && v > max) throw new Error(`${k} must be ${max} or less`);
    s[k] = k === 'equityShare' ? Math.min(1, Math.max(0, v)) : v;
  }
}

/**
 * Add a scenario as the panel's «Nytt scenario» does: the defaults, named
 * «Scenario n», with the mortgage rate prefilled from the policy rate + 2 pp
 * (rounded to 0.1; the default when unknown) and the appreciation from the
 * house growth assumption. Given fields override these.
 */
export function addSecondHomeScenario(
  blob: ExportPayload,
  args: ScenarioFields,
  policyRate: number | null,
  id = makeId('sh'),
): FieldChange[] {
  const list = blob.secondHomeScenarios ?? [];
  const label = (blob.lang === 'en' ? translations.en : translations.nb).boligPage.scenarioDefaultName;
  const s: SecondHomeScenario = {
    ...DEFAULT_SECOND_HOME_SCENARIO,
    name: `${label} ${list.length + 1}`,
    mortgageRatePct: policyRate != null ? Math.round((policyRate + 2) * 10) / 10 : DEFAULT_SECOND_HOME_SCENARIO.mortgageRatePct,
    annualAppreciationPct: blob.houseGrowthRate ?? DEFAULT_SECOND_HOME_SCENARIO.annualAppreciationPct,
    id,
  };
  applyScenarioFields(s, args);
  blob.secondHomeScenarios = [...list, s];
  return [diff(`secondHomeScenarios[${id}]`, null, s)];
}

export function updateSecondHomeScenario(blob: ExportPayload, args: ScenarioFields & { id: string }): FieldChange[] {
  const { id, ...fields } = args;
  const list = [...(blob.secondHomeScenarios ?? [])];
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) throw new Error(`no second-home scenario with id "${id}"`);
  if (!Object.values(fields).some((v) => v !== undefined)) throw new Error('no scenario fields provided');
  const before = list[idx];
  const after = { ...before };
  applyScenarioFields(after, fields);
  list[idx] = after;
  blob.secondHomeScenarios = list;
  return rowChanges('secondHomeScenarios', id, before, after);
}

export function deleteSecondHomeScenario(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.secondHomeScenarios ?? [], args.id, 'secondHomeScenarios', 'second-home scenario');
  blob.secondHomeScenarios = list;
  return changes;
}

// ── Borrowing check (the second-home panel's «Reell låneevne») ──────────────

export type BorrowingCheckFields = Partial<BoligAssumptions>;

const BORROWING_NUMBERS = ['baseSalaryOverride', 'bonusAnnual', 'rentFactorPct', 'creditFramesOverride', 'liquidOverride'] as const;
const BORROWING_NULLABLE = new Set<string>(['baseSalaryOverride', 'creditFramesOverride', 'liquidOverride']);

/**
 * Change the borrowing-check inputs as the panel's fields do
 * (FinanceContext.updateBoligAssumptions merges the patch). The three overrides
 * take null to follow the app's own figure again. Touches only `boligAssumptions`.
 */
export function updateBorrowingCheck(blob: ExportPayload, fields: BorrowingCheckFields): FieldChange[] {
  const cur: BoligAssumptions = { ...DEFAULT_BOLIG_ASSUMPTIONS, ...blob.boligAssumptions };
  const next: BoligAssumptions = { ...cur };
  let given = false;
  for (const k of BORROWING_NUMBERS) {
    const v = fields[k];
    if (v === undefined) continue;
    given = true;
    if (v === null) {
      if (!BORROWING_NULLABLE.has(k)) throw new Error(`${k} must be a number`);
    } else if (!Number.isFinite(v) || v < 0 || (k === 'rentFactorPct' && v > 100)) {
      throw new Error(`${k} must be ${k === 'rentFactorPct' ? '0-100' : '0 or more'}`);
    }
    (next as unknown as Record<string, number | null>)[k] = v;
  }
  if (fields.includeBonus !== undefined) {
    given = true;
    next.includeBonus = fields.includeBonus;
  }
  if (!given) throw new Error('no borrowing-check fields provided');
  const changes = (Object.keys(next) as (keyof BoligAssumptions)[])
    .filter((k) => next[k] !== cur[k])
    .map((k) => diff(`boligAssumptions.${k}`, cur[k], next[k]));
  if (changes.length > 0) blob.boligAssumptions = next;
  return changes;
}

// ── Transaction templates (the add-transaction dialog's saved chips) ────────

export interface TemplateFields {
  description?: string;
  amount?: number;
  /** Not "income": the dialog sets income with the kind, not a category. */
  category?: CategoryKey | null;
}

function applyTemplateFields(t: TransactionTemplate, f: TemplateFields): void {
  if (f.description !== undefined) {
    const d = f.description.trim();
    if (!d) throw new Error('description must not be blank');
    t.description = d;
  }
  if (f.amount !== undefined) {
    if (!Number.isFinite(f.amount) || f.amount < 0) throw new Error('amount must be 0 or more');
    t.amount = f.amount;
  }
  if (f.category !== undefined) {
    if (f.category === 'income') throw new Error('category "income" is not offered for a template; income is the transaction kind');
    setOpt(t, 'category', f.category ?? undefined);
  }
}

/** Save a template as «Lagre som mal» does: trimmed description, amount 0 or more, optional category. */
export function addTransactionTemplate(blob: ExportPayload, args: TemplateFields & { id: string }): FieldChange[] {
  if (args.description === undefined || args.amount === undefined) throw new Error('description and amount are required');
  const t: TransactionTemplate = { id: args.id, description: '', amount: 0 };
  applyTemplateFields(t, args);
  blob.recurringTemplates = [...(blob.recurringTemplates ?? []), t];
  return [diff(`recurringTemplates[${t.id}]`, null, t)];
}

export function updateTransactionTemplate(blob: ExportPayload, args: TemplateFields & { id: string }): FieldChange[] {
  const { id, ...fields } = args;
  const list = [...(blob.recurringTemplates ?? [])];
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) throw new Error(`no transaction template with id "${id}"`);
  if (!Object.values(fields).some((v) => v !== undefined)) throw new Error('no template fields provided');
  const before = list[idx];
  const after = { ...before };
  applyTemplateFields(after, fields);
  list[idx] = after;
  blob.recurringTemplates = list;
  return rowChanges('recurringTemplates', id, before, after);
}

export function deleteTransactionTemplate(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.recurringTemplates ?? [], args.id, 'recurringTemplates', 'transaction template');
  blob.recurringTemplates = list;
  return changes;
}

// ── Bulk actions of the transaction log («Velg») ────────────────────────────

function checkIds(blob: ExportPayload, ids: string[]): void {
  if (ids.length === 0) throw new Error('ids must not be empty');
  const have = new Set((blob.dailyTransactions ?? []).map((t) => t.id));
  const missing = ids.filter((id) => !have.has(id));
  if (missing.length) throw new Error(`no transaction with id ${missing.map((id) => `"${id}"`).join(', ')}`);
}

/**
 * «Sett kategori» on the selected rows: a category marks each row as a manual
 * choice (bank sync and rules leave it alone); null makes them uncategorized
 * and drops the mark. Applies to every selected row, income included, as the
 * log does. Touches only `dailyTransactions`.
 */
export function setTransactionsCategory(blob: ExportPayload, args: { ids: string[]; category: CategoryKey | null }): FieldChange[] {
  checkIds(blob, args.ids);
  if (args.category === 'income') throw new Error('category "income" is not offered; income is the transaction kind');
  const ids = new Set(args.ids);
  const changes: FieldChange[] = [];
  blob.dailyTransactions = (blob.dailyTransactions ?? []).map((tx) => {
    if (!ids.has(tx.id)) return tx;
    const after = { ...tx };
    setOpt(after, 'category', args.category ?? undefined);
    setOpt(after, 'categorySource', args.category ? 'manual' : undefined);
    changes.push(...rowChanges('dailyTransactions', tx.id, tx, after));
    return after;
  });
  return changes;
}

/** Rows the recategorize report lists. */
const RECATEGORIZE_SAMPLE = 20;

/**
 * «Kategoriser automatiske på nytt» on the rules card: run the rules again over
 * the rows with an automatic category. Unlike the ingest work of monthly_work
 * action run, a confident automatic label is replaced too, so a label a deleted
 * rule gave goes away. A manual choice never changes. The report counts the rows
 * and lists the first ones: a new rule can change thousands.
 */
export function recategorizeTransactions(blob: ExportPayload): { changes: FieldChange[]; report: { recategorized: number; shown: number; rows: RecategorizeChange[] } } {
  const found = recategorizeAuto(blob.dailyTransactions ?? [], blob.categoryRules ?? []).changes;
  const rows = found.slice(0, RECATEGORIZE_SAMPLE);
  const report = { recategorized: found.length, shown: rows.length, rows };
  if (found.length === 0) return { changes: [], report };
  const to = new Map(found.map((c) => [c.id, c.to]));
  const changes: FieldChange[] = [];
  blob.dailyTransactions = blob.dailyTransactions.map((tx) => {
    const category = to.get(tx.id);
    if (!category) return tx;
    changes.push(diff(`dailyTransactions[${tx.id}].category`, tx.category ?? null, category));
    return { ...tx, category };
  });
  return { changes, report };
}

/**
 * Record removed bank-imported rows in `deletedBankIds` and
 * `deletedBankTombstones`, as the app's tracked setter does, so a sync cannot
 * bring them back. The diff gives the list sizes, not the whole lists: a bulk
 * delete would otherwise repeat thousands of entries in the reply.
 */
function rememberDeletedBankRows(blob: ExportPayload, removed: DailyTransaction[]): FieldChange[] {
  const bankRows = removed.filter((t) => t.id.startsWith('eb-'));
  const changes: FieldChange[] = [];
  const idsBefore = blob.deletedBankIds ?? [];
  const idsAfter = [...new Set([...idsBefore, ...bankRows.map((t) => t.id)])];
  if (idsAfter.length !== idsBefore.length) {
    blob.deletedBankIds = idsAfter;
    changes.push(diff('deletedBankIds', { count: idsBefore.length }, { count: idsAfter.length }));
  }
  const tombBefore = blob.deletedBankTombstones ?? [];
  const tombAfter = addDeletedBankTombstones(tombBefore, bankRows);
  if (tombAfter !== tombBefore) {
    blob.deletedBankTombstones = tombAfter;
    changes.push(diff('deletedBankTombstones', { count: tombBefore.length }, { count: tombAfter.length }));
  }
  return changes;
}

/** «Slett» on the selected rows, as delete_record kind transaction does for one id (bank rows are remembered as deleted). */
export function deleteTransactions(blob: ExportPayload, args: { ids: string[] }): FieldChange[] {
  checkIds(blob, args.ids);
  const ids = new Set(args.ids);
  const before = blob.dailyTransactions ?? [];
  const removed = before.filter((t) => ids.has(t.id));
  blob.dailyTransactions = before.filter((t) => !ids.has(t.id));
  return [
    ...removed.map((t) => diff(`dailyTransactions[${t.id}]`, t, null)),
    ...rememberDeletedBankRows(blob, removed),
  ];
}

// ── Remove an old account's data (Settings › bank: «Tidligere kontoer») ─────

/**
 * Delete every transaction of one account and its name, as «Slett kontoens
 * data» does (FinanceContext.removeAccountData). The app offers it only for an
 * account that is not in a current bank connection (`connectedKeys`).
 * Bank-imported rows are remembered as deleted, so a sync cannot bring them back.
 */
export function removeAccountData(blob: ExportPayload, args: { key: string; connectedKeys: string[] }): FieldChange[] {
  if (args.connectedKeys.includes(args.key)) {
    throw new Error(`account "${args.key}" is in a current bank connection; only an account that is no longer connected can be removed`);
  }
  const before = blob.dailyTransactions ?? [];
  const removed = before.filter((t) => t.account === args.key);
  if (removed.length === 0) throw new Error(`no transactions on account "${args.key}"`);
  blob.dailyTransactions = before.filter((t) => t.account !== args.key);
  const changes = [diff(`dailyTransactions[account ${args.key}]`, removed.map((t) => t.id), []), ...rememberDeletedBankRows(blob, removed)];
  const labels = blob.accountLabels ?? {};
  if (args.key in labels) {
    const { [args.key]: name, ...rest } = labels;
    blob.accountLabels = rest;
    changes.push(diff(`accountLabels[${args.key}]`, name, null));
  }
  return changes;
}

// ── «Vis tips igjen» (Settings page) ─────────────────────────────────────────

/** Show the tips the user hid again, as FinanceContext.restoreDismissedTips does. Touches its three flags. */
export function showTipsAgain(blob: ExportPayload): FieldChange[] {
  const shown = { assumptionsNudgeDismissed: false, incomeReminderDismissedMonth: '', conservativeNudgeDismissedMonth: '' };
  const changes = (Object.keys(shown) as (keyof typeof shown)[]).filter((k) => blob[k]).map((k) => diff(k, blob[k], shown[k]));
  if (changes.length > 0) Object.assign(blob, shown);
  return changes;
}

// ── Budget suggestions («Skjul» on the Budget page's two suggestion boxes) ─

export const SUGGESTION_KINDS = ['recurring', 'link'] as const;

/**
 * Hide a suggestion for good, as FinanceContext.dismissRecurringSuggestion and
 * dismissLinkSuggestion do. Only one that shows now can be hidden: `shown` is
 * the ids get_budget view spending lists.
 */
export function dismissSuggestion(
  blob: ExportPayload, args: { kind: typeof SUGGESTION_KINDS[number]; id: string }, shown: readonly string[],
): FieldChange[] {
  const key = args.kind === 'recurring' ? 'dismissedRecurringSuggestions' : 'dismissedLinkSuggestions';
  const before = blob[key] ?? [];
  if (before.includes(args.id)) return [];
  if (!shown.includes(args.id)) throw new Error(`no ${args.kind} suggestion "${args.id}" (shown now: ${shown.join(', ') || 'none'})`);
  blob[key] = [...before, args.id];
  return [diff(key, before, blob[key])];
}

// ── Balance check (the dashboard's «Stemmer» button) ─────────────────────────

/**
 * Confirm that balances are still right, as BalanceCheckCard's «Stemmer» does:
 * no value changes, each path is stamped with `month`, and a confirmed mortgage
 * balance also gets the month as its date.
 */
export function confirmBalances(blob: ExportPayload, args: { paths: string[] }, ages: readonly BalanceAge[], month: string): FieldChange[] {
  for (const path of args.paths) {
    if (!ages.some((a) => a.path === path)) throw new Error(`no balance "${path}" to confirm (paths: ${ages.map((a) => a.path).join(', ') || 'none'})`);
  }
  const before = blob.touched ?? {};
  const next = touchPaths(before, args.paths, month);
  const changes: FieldChange[] = [];
  for (const path of new Set(args.paths)) if (before[path] !== month) changes.push(diff(`touched.${path}`, before[path] ?? null, month));
  if (next !== before) blob.touched = next;
  if (args.paths.includes('assets.houseDebt') && blob.homeowner && blob.homeowner.currentMortgageBalanceAsOf !== month) {
    changes.push(diff('homeowner.currentMortgageBalanceAsOf', blob.homeowner.currentMortgageBalanceAsOf ?? null, month));
    blob.homeowner = { ...blob.homeowner, currentMortgageBalanceAsOf: month };
  }
  return changes;
}

// ── Reminders (Innstillinger › Påminnelser, and the bell's two buttons) ──────

export interface ReminderFields extends Partial<ReminderSetting> {
  id: ReminderId;
  /** 'YYYY-MM-DD', after today; null shows it again. */
  snoozedUntil?: string | null;
  skip?: boolean;
}

/**
 * Change one reminder, as RemindersCard, and the bell's «Senere» and «Ikke denne gangen»
 * (snooze to a day, skip this period). A value outside what the page offers is
 * refused, not clamped. A new `when` without `n` starts at that type's own `n`.
 */
export function setReminder(blob: ExportPayload, args: ReminderFields, now: Wall): FieldChange[] {
  const { id, snoozedUntil, skip, ...given } = args;
  const { state, sources } = reminderInputs(blob, now);
  const before = state.items[id] ?? DEFAULT_SETTINGS[id];
  const changed = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Partial<ReminderSetting>;
  if (Object.keys(changed).length === 0 && snoozedUntil === undefined && !skip) throw new Error('no reminder fields provided');
  const after: ReminderSetting = { ...before, ...changed };
  if (after.when !== before.when && given.n === undefined) after.n = WHEN_DEFAULT_N[after.when];
  if (!ALLOWED_WHEN[id].includes(after.when)) throw new Error(`when for "${id}" is one of: ${ALLOWED_WHEN[id].join(', ')}`);
  if (given.when === 'afterPayday' && !(sources.payday >= 1)) throw new Error('"afterPayday" needs a payday: set it with edit_income action set_payday first');
  const [lo, hi] = N_RANGE[after.when];
  if (!Number.isInteger(after.n) || after.n < lo || after.n > hi) throw new Error(`n for "${after.when}" is a whole number from ${lo} to ${hi}`);
  const next: RemindersState = { items: { ...state.items }, snoozedUntil: { ...state.snoozedUntil }, skipped: { ...state.skipped } };
  const changes: FieldChange[] = [];
  for (const k of Object.keys(after) as (keyof ReminderSetting)[]) {
    if (before[k] !== after[k]) changes.push(diff(`reminders.items.${id}.${k}`, before[k], after[k]));
  }
  if (changes.length > 0) next.items[id] = after;
  if (snoozedUntil !== undefined && (snoozedUntil ?? undefined) !== state.snoozedUntil[id]) {
    if (snoozedUntil !== null && (!isValidYearMonthDay(snoozedUntil) || snoozedUntil <= wallDay(now))) throw new Error('snoozedUntil must be a day after today (YYYY-MM-DD)');
    changes.push(diff(`reminders.snoozedUntil.${id}`, state.snoozedUntil[id] ?? null, snoozedUntil));
    if (snoozedUntil === null) delete next.snoozedUntil[id];
    else next.snoozedUntil[id] = snoozedUntil;
  }
  if (skip) {
    const status = reminderStatus(id, state, sources, now);
    if (!status.due || !status.period) throw new Error(`the "${id}" reminder does not show now, so there is nothing to skip`);
    changes.push(diff(`reminders.skipped.${id}`, state.skipped[id] ?? null, status.period));
    next.skipped[id] = status.period;
  }
  if (changes.length > 0) blob.reminders = next;
  return changes;
}
