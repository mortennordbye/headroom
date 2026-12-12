// Import from Skatteetaten (the Salary page's «Importer fra Skatteetaten») and
// the stored settlements for the read tools. The import reads the file with the
// app's own parser and plans and applies it with the app's own functions, as
// the import window and FinanceContext.applySkatteetatenImport do: payslips
// (existing months keep base and holiday pay, and net plus any other employer's
// pay in a job change month; new months get net = cash pay − tax), budget income
// that was the old net, the tax card when the file carries a different one, and
// `skatteetaten`.
//
// applySkatteetatenImport mutates the blob it is given (the caller passes a
// clone) and returns the diff.

import type { ExportPayload } from '../src/context/FinanceContext';
import { sanitizeTaxCard } from '../src/lib/forskuddstrekk';
import {
  applySkatteetatenIncomes, applySkatteetatenPayslips, monthTotals, parseSkatteetatenExport, planSkatteetatenImport, sanitizeSkatteetatenData,
  settlementResult, type MonthTotal, type SkatteetatenImportPlan,
} from '../src/lib/skatteetaten/model';
import { stableStringify } from '../src/lib/stableStringify';
import { diff, type FieldChange } from './util';

/** The file from the bookmarklet, in UTF-8 bytes. */
export const MAX_SKATTEETATEN_BYTES = 2 * 1024 * 1024;

export interface PreparedSkatteetatenImport {
  totals: MonthTotal[];
  plan: SkatteetatenImportPlan;
}

/** Read the file and plan it against the stored payslips and tax card. Throws with the parser's message. */
export function prepareSkatteetatenImport(blob: ExportPayload, text: string): PreparedSkatteetatenImport {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_SKATTEETATEN_BYTES) throw new Error(`the file is ${bytes} bytes; the limit is ${MAX_SKATTEETATEN_BYTES}`);
  const exp = parseSkatteetatenExport(text.replace(/^\uFEFF/, ''));
  const plan = planSkatteetatenImport(exp, blob.payslips ?? {}, sanitizeTaxCard(blob.taxCard));
  return { totals: monthTotals(exp), plan };
}

/** What the import window shows before «Importer». Writes nothing. */
export function skatteetatenImportPreview({ plan }: PreparedSkatteetatenImport) {
  const count = (k: 'new' | 'changed' | 'same') => plan.months.filter((m) => m.kind === k).length;
  return {
    months: { new: count('new'), changed: count('changed'), same: count('same') },
    newMonths: plan.months.filter((m) => m.kind === 'new')
      .map((m) => ({ month: m.month, gross: m.after.gross, tax: m.after.tax, net: m.after.net, employers: m.employers })),
    changedMonths: plan.months.filter((m) => m.kind === 'changed')
      .map((m) => ({ month: m.month, before: m.before, after: m.after, employers: m.employers })),
    taxCard: plan.taxCard,
    lastMonth: plan.data.lastMonth,
    settlements: plan.data.settlements.map((s) => ({ ...s, result: settlementResult(s) })),
    prognosis: plan.data.prognosis,
    importedAt: plan.data.importedAt,
  };
}

/** Write the import into the blob, as applySkatteetatenImport does. */
export function applySkatteetatenImport(blob: ExportPayload, { totals, plan }: PreparedSkatteetatenImport): FieldChange[] {
  const changes: FieldChange[] = [];
  const before = blob.payslips ?? {};
  const next = applySkatteetatenPayslips(before, plan, totals);
  for (const m of plan.months) {
    if (m.kind !== 'same') changes.push(diff(`payslips.${m.month}`, before[m.month] ?? null, next[m.month]));
  }
  blob.payslips = next;
  const incomes = blob.monthlyIncomes ?? {};
  const nextIncomes = applySkatteetatenIncomes(incomes, plan);
  if (nextIncomes !== incomes) {
    for (const m of plan.months) {
      if (nextIncomes[m.month] !== incomes[m.month]) changes.push(diff(`monthlyIncomes.${m.month}`, incomes[m.month] ?? null, nextIncomes[m.month]));
    }
    blob.monthlyIncomes = nextIncomes;
  }
  if (plan.taxCard) {
    changes.push(diff('taxCard', blob.taxCard ?? null, plan.taxCard.after));
    blob.taxCard = plan.taxCard.after;
  }
  const prevData = blob.skatteetaten ?? null;
  if (stableStringify(prevData) !== stableStringify(plan.data)) changes.push(diff('skatteetaten', prevData, plan.data));
  blob.skatteetaten = plan.data;
  return changes;
}

/** The year's settlement from the last import, or null when it has none. */
export function taxSettlementFor(blob: ExportPayload, year: number) {
  const s = sanitizeSkatteetatenData(blob.skatteetaten)?.settlements.find((x) => x.year === year);
  return s
    ? { income: s.income, withheld: s.withheld, assessedTax: s.assessedTax, result: settlementResult(s), source: 'skatteetaten' as const }
    : null;
}

/** The newest a-melding month the last import covers ('YYYY-MM'), or null. */
export function ameldingThrough(blob: ExportPayload): string | null {
  return sanitizeSkatteetatenData(blob.skatteetaten)?.lastMonth ?? null;
}

/** Skatteetaten's forecast behind the tax card and when it was imported, for get_income view summary. */
export function skatteetatenSalaryFields(blob: ExportPayload) {
  const data = sanitizeSkatteetatenData(blob.skatteetaten);
  return { skatteetatenPrognosis: data?.prognosis ?? null, skatteetatenImportedAt: data?.importedAt ?? null };
}
