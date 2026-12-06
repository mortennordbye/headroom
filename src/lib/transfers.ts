// Detect internal transfers: money moved between two of the user's own connected
// accounts shows up twice — an expense (out of account A) and an income (into
// account B) — which double-counts and inflates both spending and income. This
// finds those matched pairs so the budget analysis can net them out.
//
// Conservative by design (this is money math): a pair matches only when it's an
// opposite-kind, exactly-equal-amount move between two DIFFERENT connected
// accounts within a few days. Ambiguous matches (more than one candidate income
// for an expense in the window) are skipped rather than guessed — a false net
// is worse than a missed one, and every netted row is still shown (marked) in
// the ledger so the user can see what happened.
//
// Separately, a row whose counterparty account number is one of the user's own
// connected accounts (as stamped by bank sync) is an internal transfer outright,
// whatever the amount or timing: the bank itself says where the money went.
//
// Money into a loan account is never a transfer: a payment to one is debt
// service. Money out of a loan account (a payout or top-up into checking) still
// nets, or it would count as both spending and income. Bank sync stamps the
// account type on rows (`accountType`); a row synced before that counts as on a
// loan account when any other row of the same account carries the LOAN type.
// Loan rows never take part in own-account matching (bank sync stamps no number
// on them). A card account is netted like any other:
// its purchases are synced and counted as spending already, so the payment
// that clears the card would count them twice.
import type { DailyTransaction } from '../context/FinanceContext';

// Max days between the two legs of an internal transfer. Own-account moves
// usually settle same-day or next-day; 3 covers weekend lag without being loose.
const WINDOW_DAYS = 3;

function dayNumber(iso: string): number {
  const t = Date.parse(`${iso}T00:00:00`);
  return Number.isFinite(t) ? Math.round(t / 86_400_000) : NaN;
}

// A row is a transfer candidate only if it came from a connected account (has an
// `account` key) — a manual cash row can't be an internal bank transfer.
function isCandidate(t: DailyTransaction): boolean {
  return typeof t.account === 'string' && t.account.length > 0 && Number.isFinite(t.amount) && t.amount > 0;
}

/**
 * Canonical form of an account number for comparison: whitespace, dots and
 * dashes dropped, upper-cased, and a Norwegian IBAN ("NO" + 2 check digits + the
 * 11-digit BBAN) reduced to its BBAN so the two spellings of one account match.
 * Empty string when there's nothing usable.
 */
export function normalizeAccountNumber(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\s.-]/g, '').toUpperCase();
  const no = /^NO\d{2}(\d{11})$/.exec(s);
  return no ? no[1] : s;
}

/**
 * Return the ids of transactions that are legs of a detected internal transfer
 * (both the outgoing and incoming side). Empty when nothing matches.
 */
export function findInternalTransferIds(txs: DailyTransaction[]): Set<string> {
  const matched = new Set<string>();
  // Accounts known to be loan accounts (ISO 20022 type LOAN), by row key, from
  // any row of theirs that carries the type.
  const loanAccounts = new Set<string>();
  for (const t of txs) {
    if (typeof t.account === 'string' && t.accountType === 'LOAN') loanAccounts.add(t.account);
  }
  const onLoan = (t: DailyTransaction) => loanAccounts.has(t.account as string);
  // Loan rows stay in these pools for the equal-amount pass, where a payment
  // into a loan account still makes an ambiguous match ambiguous.
  const expenses = txs.filter((t) => isCandidate(t) && t.kind !== 'income');
  const incomes = txs.filter((t) => isCandidate(t) && t.kind === 'income');
  const withinWindow = (a: DailyTransaction, b: DailyTransaction) => {
    const da = dayNumber(a.date);
    const db = dayNumber(b.date);
    return Number.isFinite(da) && Number.isFinite(db) && Math.abs(da - db) <= WINDOW_DAYS;
  };

  // Own-account matching: the user's own account numbers are the ones stamped on
  // their connected rows; a row paying to / receiving from one of those (and not
  // its own account) is a move between the user's accounts. Loan rows are left
  // out: a loan row synced before the type was known can still carry its number,
  // and that number must not count as own.
  const numbered = [...expenses, ...incomes].filter((t) => !onLoan(t));
  // Each own number also maps to the row keys of its account, so a row of that
  // account synced before numbers were stamped can still be the partner leg.
  const own = new Map<string, Set<string>>();
  for (const t of numbered) {
    const n = normalizeAccountNumber(t.accountNumber);
    if (!n) continue;
    const keys = own.get(n) ?? new Set<string>();
    keys.add(t.account as string);
    own.set(n, keys);
  }
  // Only a row that itself sits on an own account (has `accountNumber`) can
  // start a match: rows from loan accounts carry no number (server
  // `ownAccountNumber`), and their legs are debt service, not transfers.
  const byNumber: DailyTransaction[] = [];
  for (const t of numbered) {
    const mine = normalizeAccountNumber(t.accountNumber);
    const cp = normalizeAccountNumber(t.counterpartyAccountNumber);
    if (mine && cp && own.has(cp) && cp !== mine) {
      matched.add(t.id);
      byNumber.push(t);
    }
  }

  // Legs already paired, either direction, so no row is claimed twice.
  const usedIncome = new Set<string>();
  const usedExpense = new Set<string>();
  // The other leg of a row matched by account number may carry no counterparty
  // number itself. Look for it on the account the number names: opposite kind,
  // same amount, within the window, and exactly one candidate. A candidate that
  // names some other counterparty is a different payment, never the partner.
  for (const t of byNumber) {
    const isIncome = t.kind === 'income';
    if ((isIncome ? usedIncome : usedExpense).has(t.id)) continue;
    const mine = normalizeAccountNumber(t.accountNumber);
    const cp = normalizeAccountNumber(t.counterpartyAccountNumber);
    const usedPool = isIncome ? usedExpense : usedIncome;
    const partners = numbered.filter(
      (p) => {
        const pcp = normalizeAccountNumber(p.counterpartyAccountNumber);
        const pn = normalizeAccountNumber(p.accountNumber);
        return (
          (p.kind === 'income') !== isIncome &&
          !usedPool.has(p.id) &&
          (!pcp || pcp === mine) &&
          (pn ? pn === cp : own.get(cp)?.has(p.account as string) === true) &&
          p.amount === t.amount &&
          withinWindow(t, p)
        );
      },
    );
    if (partners.length === 1) {
      (isIncome ? usedIncome : usedExpense).add(t.id);
      usedPool.add(partners[0].id);
      matched.add(partners[0].id);
    }
  }

  if (!expenses.length || !incomes.length) return matched;

  for (const e of expenses) {
    if (matched.has(e.id)) continue; // already proven by account number
    const eDay = dayNumber(e.date);
    if (!Number.isFinite(eDay)) continue;
    // Candidate incomes: same amount, a DIFFERENT account, within the window,
    // not already claimed by another expense.
    const candidates = incomes.filter(
      (i) =>
        !usedIncome.has(i.id) &&
        !matched.has(i.id) &&
        i.account !== e.account &&
        i.amount === e.amount &&
        Number.isFinite(dayNumber(i.date)) &&
        Math.abs(dayNumber(i.date) - eDay) <= WINDOW_DAYS,
    );
    // Exactly one unambiguous counterpart → treat as an internal transfer.
    // Zero or several (can't tell which) → leave it in the spend numbers.
    if (candidates.length !== 1) continue;
    const i = candidates[0];
    // Money into a loan account is debt service, never a transfer. The loan leg
    // stays a candidate above, so a payment that could be it is ambiguous.
    if (onLoan(i)) continue;
    // The same check from the income side: the income must have this expense as
    // its only possible counterpart, or the pair is a guess.
    const iDay = dayNumber(i.date);
    const counterparts = expenses.filter(
      (x) =>
        !matched.has(x.id) &&
        x.account !== i.account &&
        x.amount === i.amount &&
        Number.isFinite(dayNumber(x.date)) &&
        Math.abs(dayNumber(x.date) - iDay) <= WINDOW_DAYS,
    );
    if (counterparts.length === 1) {
      usedIncome.add(i.id);
      matched.add(e.id);
      matched.add(i.id);
    }
  }
  return matched;
}
