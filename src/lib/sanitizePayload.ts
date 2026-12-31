// Coerce a loaded/imported finance blob so a hand-edited or corrupted value
// (e.g. `assets.portfolio: "5000"` or `NaN`) can't leak into money-math and
// charts, then get auto-saved over good data. Conservative by design: it only
// ever touches fields that are *supposed* to be numeric (identified by a schema
// of defaults), coercing strings→numbers and dropping unparseable ones so the
// caller's `{...DEFAULT, ...data}` merge fills the gap. It never removes or
// rewrites non-numeric data. Pure + unit-tested; applied at the apply boundary.

import { currentMonthKey } from './date';
import { repairLoanFields } from './rateHistory';
import { HOME_USE_MAX, HOME_USE_VALUES } from './secondHome';

/**
 * A finite number, or undefined if the value can't be one.
 *
 * Deliberately MORE lenient than `parseLocaleNumber` in validators.ts: this
 * strips every space ("12 00" → 1200) to salvage locale-formatted values
 * from an already-stored / hand-edited / imported blob, whereas parseLocaleNumber
 * accepts only exact groups of three so an ambiguous live keystroke errors instead. Keep the grammars
 * distinct on purpose (input strict, salvage lenient).
 */
export function coerceNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed === '') return undefined;
    // Accept a comma decimal and thousands spaces (locale-formatted input).
    const n = Number(trimmed.replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

// Coerce the numeric-typed fields of `obj` (as marked by `schema`, whose
// number-valued keys define which fields are numeric). Unparseable numeric
// fields are dropped so a downstream `{...default, ...result}` merge restores
// them — except in 'zero' mode (array items, balance snapshots), where no such
// merge exists downstream, so unparseable values become 0 instead of leaving an
// `undefined` to NaN-poison unguarded sums. Non-numeric fields pass through
// untouched.
function coerceBySchema(obj: unknown, schema: object, onInvalid: 'drop' | 'zero' = 'drop'): Record<string, unknown> {
  if (!obj || typeof obj !== 'object') return {};
  const out: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
  const schemaRec = schema as Record<string, unknown>;
  for (const key of Object.keys(schema)) {
    if (typeof schemaRec[key] === 'number' && key in out) {
      const c = coerceNumber(out[key]);
      if (c !== undefined) out[key] = c;
      else if (onInvalid === 'drop') delete out[key];
      else out[key] = 0;
    }
  }
  return out;
}

// Coerce every value of a `Record<string, number>` (e.g. monthlyIncomes),
// dropping entries whose value can't be a finite number.
function coerceNumberRecord(obj: unknown): Record<string, number> {
  if (!obj || typeof obj !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const c = coerceNumber(v);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

const TOP_LEVEL_NUMERIC = [
  'income', 'savingsTargetPercent', 'growthReturnRate', 'houseGrowthRate',
  'cashGrowthRate', 'cryptoGrowthRate', 'nokToUsd', 'customCurrencyRate',
  'customTaxRatePct', 'payday',
] as const;

const NUMBER_RECORDS = ['monthlyIncomes', 'netWorthHistory', 'categoryBudgets', 'savingsMonthOverrides'] as const;

// Numeric fields of the array-of-objects payload fields, as item schemas
// (same number-marks-numeric convention as `objectSchemas`).
const ARRAY_ITEM_SCHEMAS: Record<string, object> = {
  fixedExpenses: { amount: 0 },
  savings: { amount: 0, percent: 0, bufferTargetAmount: 0, postedAmount: 0 },
  dailyTransactions: { amount: 0 },
  bonuses: { amount: 0 },
  overtime: { amount: 0 },
  jobs: { billingRate: 0, commissionPct: 0 },
  // A percentage row carries its share here; an imported "50" as a string must
  // coerce, or the resolver reads it as absent and the row silently freezes.
  savingsAllocations: { percent: 0, amount: 0 },
  debts: { balance: 0, rate: 0, minPayment: 0, creditLimit: 0, closingDay: 0, paymentDay: 0 },
  // Second-home scenarios are flat by design so every numeric input is coerced
  // here (non-numeric keys — id/name/strategy — pass through untouched).
  secondHomeScenarios: {
    purchasePrice: 0, dokumentavgiftPct: 0, tinglysingsgebyr: 0, otherPurchaseCosts: 0,
    equityShare: 0, mortgageRatePct: 0, termYears: 0,
    monthlyRent: 0, vacancyPct: 0, monthlyOperatingCosts: 0, deductibleCostsAnnual: 0,
    renovationCost: 0, afterRepairValue: 0, refinanceLtvPct: 0,
    holdYears: 0, annualAppreciationPct: 0, saleAgentFeePct: 0, documentedImprovements: 0,
    marginalWealthTaxPct: 0, arvSizeSqm: 0,
  },
};

// Keys an array item must carry: an absent one is filled with this value (a
// present but unparseable one is already zeroed by the 'zero' mode). The payoff
// maths reads a debt's balance, rate and minPayment, so none may be missing;
// creditLimit stays optional (absent = no credit frame).
const ARRAY_ITEM_REQUIRED: Record<string, object> = {
  debts: { balance: 0, rate: 0, minPayment: 0 },
};

// A debt whose payment was never entered (absent or unparseable) is filled with
// 0 above, and after that an entered 0 and a missing one look the same. Mark it
// so the UI can say the payment is unknown; saving a payment clears the mark. A
// revolving line is paid in full, so it has no payment to miss. A stored mark on
// a debt that now has a payment above 0 (set outside the form, e.g. a hand edit
// or an import) is stale and is dropped.
function withPaymentFlag(key: string, raw: object, item: Record<string, unknown>): Record<string, unknown> {
  if (key !== 'debts') return item;
  const debt = raw as Record<string, unknown>;
  const payment = coerceNumber(debt.minPayment);
  if (debt.revolving !== true && payment === undefined) return { ...item, minPaymentUnknown: true };
  if (payment !== undefined && payment > 0 && 'minPaymentUnknown' in item) {
    const { minPaymentUnknown: _stale, ...rest } = item;
    return rest;
  }
  return item;
}

// A fixed expense's switches are true, false or absent: the server refuses to save
// anything else, so another value is dropped (off).
function dropBadSwitches(e: unknown): unknown {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
  const bad = (['followsLoan', 'rollover'] as const).filter(k => k in e && typeof (e as Record<string, unknown>)[k] !== 'boolean');
  return bad.length ? Object.fromEntries(Object.entries(e).filter(([k]) => !(bad as string[]).includes(k))) : e;
}

// How the owner uses a second home. A value the server would refuse is dropped, so
// the field reads as its default; a 0 in its place would change the tax.
function repairHomeUse(scenario: unknown): unknown {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) return scenario;
  const s: Record<string, unknown> = { ...(scenario as Record<string, unknown>) };
  for (const [k, values] of Object.entries(HOME_USE_VALUES)) {
    if (k in s && !(values as readonly unknown[]).includes(s[k])) delete s[k];
  }
  for (const [k, max] of Object.entries(HOME_USE_MAX)) {
    if (!(k in s)) continue;
    const n = coerceNumber(s[k]);
    if (n === undefined || n < 0 || n > max) delete s[k];
    else s[k] = n;
  }
  if ('wealthTaxFromBalances' in s && typeof s.wealthTaxFromBalances !== 'boolean') delete s.wealthTaxFromBalances;
  return s;
}

// Schemas (default objects) for the nested numeric objects, keyed by their
// payload field name. Passed in by the caller so this stays decoupled from the
// context (no import cycle) — only the numeric-typed keys are coerced. `object`
// (not Record) so named interfaces like `Assets` are accepted directly.
export type NumericObjectSchemas = Record<string, object>;

/**
 * Return a sanitized shallow copy of a finance blob. Non-object input is
 * returned as-is (the caller already guards null/first-run).
 */
export function sanitizePayload<T>(data: T, objectSchemas: NumericObjectSchemas): T {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const out: Record<string, unknown> = { ...(data as Record<string, unknown>) };

  for (const key of TOP_LEVEL_NUMERIC) {
    if (key in out) {
      const c = coerceNumber(out[key]);
      if (c === undefined) delete out[key];
      else out[key] = c;
    }
  }

  for (const [key, schema] of Object.entries(objectSchemas)) {
    if (out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = coerceBySchema(out[key], schema);
    }
  }

  // The OTP bonus share posted per year (older data): keep finite, non-negative amounts only.
  const pension = out.pension as Record<string, unknown> | undefined;
  if (pension && typeof pension === 'object' && 'otpBonusPostedByYear' in pension) {
    const raw = Array.isArray(pension.otpBonusPostedByYear) ? {} : pension.otpBonusPostedByYear;
    const posted = Object.fromEntries(Object.entries(coerceNumberRecord(raw)).filter(([, v]) => v >= 0));
    out.pension = { ...pension, otpBonusPostedByYear: posted };
  }
  // The OTP share posted per row: keep well-formed entries with finite, non-negative amounts only.
  // Not an object: drop the key, so an older per-year record is read rather than an empty one.
  const perRow = out.pension as Record<string, unknown> | undefined;
  if (perRow && typeof perRow === 'object' && 'otpBonusPosted' in perRow) {
    const raw = perRow.otpBonusPosted;
    const isRecord = !!raw && typeof raw === 'object' && !Array.isArray(raw);
    const kept: Record<string, unknown> = {};
    for (const [key, e] of isRecord ? Object.entries(raw as Record<string, unknown>) : []) {
      if (!e || typeof e !== 'object') continue;
      const r = e as Record<string, unknown>;
      const pay = coerceNumber(r.pay);
      const otp = coerceNumber(r.otp);
      const owed = r.owed === undefined ? undefined : coerceNumber(r.owed);
      if ((r.kind !== 'bonus' && r.kind !== 'overtime') || typeof r.date !== 'string') continue;
      if (pay === undefined || pay < 0 || otp === undefined || otp < 0 || (r.owed !== undefined && (owed === undefined || owed < 0))) continue;
      kept[key] = {
        kind: r.kind, ...(typeof r.type === 'string' ? { type: r.type } : {}), date: r.date,
        ...(typeof r.jobId === 'string' ? { jobId: r.jobId } : {}),
        pay, otp, ...(owed ? { owed } : {}),
      };
    }
    const { otpBonusPosted: _raw, ...rest } = perRow;
    out.pension = isRecord ? { ...rest, otpBonusPosted: kept } : rest;
  }
  // The OTP scheme's job link is an id or absent; anything else would match no pay.
  const linked = out.pension as Record<string, unknown> | undefined;
  if (linked && typeof linked === 'object' && 'otpJobId' in linked && typeof linked.otpJobId !== 'string') {
    const { otpJobId: _drop, ...rest } = linked;
    out.pension = rest;
  }

  // The mortgage, the planned loan and the debts: loan type and past rates.
  const repairLoans = (slices: Record<string, unknown>, month: string) => {
    for (const key of ['homeowner', 'loan'] as const) if (slices[key]) slices[key] = repairLoanFields(slices[key], month);
    for (const key of ['debts', 'secondHomeScenarios'] as const) {
      if (Array.isArray(slices[key])) slices[key] = slices[key].map((x: unknown) => repairLoanFields(x, month));
    }
    if (Array.isArray(slices.fixedExpenses)) slices.fixedExpenses = slices.fixedExpenses.map(dropBadSwitches);
  };
  repairLoans(out, currentMonthKey());
  if (Array.isArray(out.secondHomeScenarios)) out.secondHomeScenarios = out.secondHomeScenarios.map(repairHomeUse);

  for (const key of NUMBER_RECORDS) {
    if (out[key] && typeof out[key] === 'object') {
      out[key] = coerceNumberRecord(out[key]);
    }
  }

  for (const [key, schema] of Object.entries(ARRAY_ITEM_SCHEMAS)) {
    if (Array.isArray(out[key])) {
      out[key] = (out[key] as unknown[]).map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? withPaymentFlag(key, item, { ...ARRAY_ITEM_REQUIRED[key], ...coerceBySchema(item, schema, 'zero') })
          : item,
      );
    }
  }

  // What was taken out of a recorded total: a value that is no number is dropped,
  // so the month reads as not answered.
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (isObject(out.netWorthHistoryDeductions)) {
    out.netWorthHistoryDeductions = Object.fromEntries(Object.entries(out.netWorthHistoryDeductions).flatMap(([month, d]) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !isObject(d)) return [];
      const kept = Object.fromEntries(['debt', 'coOwners', 'ownPct', 'debtPct'].flatMap((k) => {
        const n = coerceNumber(d[k]);
        return n === undefined || (k !== 'coOwners' && n < 0) ? [] : [[k, n]];
      }));
      return Object.keys(kept).length ? [[month, kept]] : [];
    }));
  } else if (out.netWorthHistoryDeductions !== undefined) {
    delete out.netWorthHistoryDeductions;
  }

  // Balance snapshots hold nested copies of the schema objects (assets, loan,
  // pension, …), stored and re-applied verbatim — coerce their numeric fields
  // too so an old/hand-edited snapshot can't NaN the composition chart.
  const snaps = out.balanceSnapshots;
  if (snaps && typeof snaps === 'object' && !Array.isArray(snaps)) {
    const cleaned: Record<string, unknown> = {};
    for (const [month, snap] of Object.entries(snaps as Record<string, unknown>)) {
      if (snap && typeof snap === 'object' && !Array.isArray(snap)) {
        const s: Record<string, unknown> = { ...(snap as Record<string, unknown>) };
        for (const [key, schema] of Object.entries(objectSchemas)) {
          if (s[key] && typeof s[key] === 'object' && !Array.isArray(s[key])) {
            s[key] = coerceBySchema(s[key], schema, 'zero');
          }
        }
        // Snapshots also carry the month's non-mortgage debts (an array, so the
        // object-schema loop above skips it) — coerce its items like top-level debts.
        if (Array.isArray(s.debts)) {
          s.debts = (s.debts as unknown[]).map((item) =>
            item && typeof item === 'object' && !Array.isArray(item)
              ? { ...ARRAY_ITEM_REQUIRED.debts, ...coerceBySchema(item, ARRAY_ITEM_SCHEMAS.debts, 'zero') }
              : item,
          );
        }
        if (s.debtsEstimated !== undefined && s.debtsEstimated !== true) delete s.debtsEstimated;
        // v2/v3 snapshot fields: the month's fixed-expense envelopes and its
        // savings, forward assumptions and category budgets. Same 'zero' policy
        // as the rest of the snapshot (no downstream default merge) so a
        // hand-edited value can't NaN a historical envelope/projection.
        for (const key of ['fixedExpenses', 'savings'] as const) {
          if (Array.isArray(s[key])) {
            s[key] = (s[key] as unknown[]).map((item) =>
              item && typeof item === 'object' && !Array.isArray(item)
                ? coerceBySchema(item, ARRAY_ITEM_SCHEMAS[key], 'zero')
                : item,
            );
          }
        }
        if (s.assumptions && typeof s.assumptions === 'object' && !Array.isArray(s.assumptions)) {
          s.assumptions = coerceBySchema(
            s.assumptions,
            { savingsTargetPercent: 0, growthReturnRate: 0, houseGrowthRate: 0 },
            'zero',
          );
        }
        if (s.categoryBudgets && typeof s.categoryBudgets === 'object' && !Array.isArray(s.categoryBudgets)) {
          s.categoryBudgets = coerceNumberRecord(s.categoryBudgets);
        }
        repairLoans(s, month);
        cleaned[month] = s;
      } else {
        cleaned[month] = snap;
      }
    }
    out.balanceSnapshots = cleaned;
  }

  return out as T;
}
