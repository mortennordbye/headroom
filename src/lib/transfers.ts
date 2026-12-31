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
import type { CategoryKey } from './categories';
import { categorize } from './categorize';
import { buildMatchHaystack, normalizeMatchText } from './text';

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

const MOD11_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

/** Whether 11 digits carry a valid Norwegian MOD11 control digit (all zeros pass MOD11 but are no account). */
function validMod11(n: string): boolean {
  if (/^0+$/.test(n)) return false;
  const sum = MOD11_WEIGHTS.reduce((acc, w, i) => acc + w * Number(n[i]), 0);
  const check = (11 - (sum % 11)) % 11;
  return check !== 10 && check === Number(n[10]);
}

/** Whether an IBAN (already without spaces, upper-case) passes the ISO 13616 mod-97 check. */
function validIbanChecksum(iban: string): boolean {
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const digits = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

/**
 * An account number typed by the user, in the form rows are compared on
 * (`normalizeAccountNumber`), or null when it isn't a valid one. A Norwegian
 * number ("1234.56.78903", "1234 56 78903") must pass MOD11; an IBAN must pass
 * the mod-97 check, and a Norwegian IBAN also MOD11 (it comes back as its
 * 11-digit BBAN). Checking here catches a typo when it is typed instead of
 * silently never matching a row.
 */
export function parseAccountNumber(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\s.-]/g, '').toUpperCase();
  if (/^\d{11}$/.test(s)) return validMod11(s) ? s : null;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s) || !validIbanChecksum(s)) return null;
  if (!s.startsWith('NO')) return s;
  const bban = s.slice(4);
  return /^\d{11}$/.test(bban) && validMod11(bban) ? bban : null;
}

/**
 * 11 digits shown the Norwegian way ("1234.56.78903"), an IBAN in groups of
 * four. Empty for a non-string, which an imported blob may hold.
 */
export function formatAccountNumber(n: string): string {
  if (typeof n !== 'string') return '';
  if (/^\d{11}$/.test(n)) return `${n.slice(0, 4)}.${n.slice(4, 6)}.${n.slice(6)}`;
  return /^[A-Z]{2}\d{2}/.test(n) ? n.replace(/(.{4})(?=.)/g, '$1 ') : n;
}

function withinWindow(a: DailyTransaction, b: DailyTransaction): boolean {
  const da = dayNumber(a.date);
  const db = dayNumber(b.date);
  return Number.isFinite(da) && Number.isFinite(db) && Math.abs(da - db) <= WINDOW_DAYS;
}

// Two legs of one move: the same kroner, or the same amount in one other currency
// (the legs can book on different days and so get different rates).
function sameSum(a: DailyTransaction, b: DailyTransaction): boolean {
  return a.amount === b.amount
    || (a.originalCurrency !== undefined && a.originalCurrency === b.originalCurrency && a.originalAmount === b.originalAmount);
}

// Categories whose rows are card purchases. Bills (utilities, housing, insurance)
// are left out: their words are also surnames ("Strøm"), and a wrong hit here
// would count a real transfer as spending.
const PURCHASE_CATEGORIES: ReadonlySet<CategoryKey> = new Set<CategoryKey>([
  'groceries', 'dining', 'transport', 'travel', 'health', 'personalcare', 'entertainment', 'shopping', 'subscriptions',
]);

// Words that say the row is a move, whatever its memo names ("Overføring parkering").
// "Fra konto:" at the start is only the account that paid a purchase.
const TRANSFER_WORD = /(?:^|[^\p{L}])(?:overf[øo]r\p{L}*|\p{L}*sparing|sparekonto\p{L}*|egen konto|til:? .*konto|fra:? (?!konto).*konto)(?!\p{L})/u;

const saysTransfer = (t: DailyTransaction) => TRANSFER_WORD.test(buildMatchHaystack(t.merchant, t.description));

// Whether the row's own text (or merchant code) names a shop. It asks the built-in
// table, not the stored category: a user can label a real transfer "Reise".
function isPurchase(t: DailyTransaction): boolean {
  return !saysTransfer(t) && PURCHASE_CATEGORIES.has(categorize({ merchant: t.merchant, description: t.description, mcc: t.mcc }).category);
}

// Loan accounts (ISO 20022 type LOAN) as the rows know them: the row keys of
// accounts with any LOAN-typed row, and the account numbers seen on rows of
// those accounts (a loan row synced before the type was known can still carry
// its number).
function loanAccountsOf(txs: DailyTransaction[]): { keys: Set<string>; numbers: Set<string> } {
  const keys = new Set<string>();
  for (const t of txs) {
    if (typeof t.account === 'string' && t.accountType === 'LOAN') keys.add(t.account);
  }
  const numbers = new Set<string>();
  for (const t of txs) {
    const n = normalizeAccountNumber(t.accountNumber);
    if (n && keys.has(t.account as string)) numbers.add(n);
  }
  return { keys, numbers };
}

/**
 * Ids of connected-account expenses that pay into a known loan account: their
 * counterparty number is a loan account's, or an income of the same amount
 * lands on a loan account within the transfer window. Debt service, so never
 * a transfer to suggest.
 */
export function findLoanPaymentIds(txs: DailyTransaction[]): Set<string> {
  const loan = loanAccountsOf(txs);
  const out = new Set<string>();
  if (loan.keys.size === 0) return out;
  const loanIncomes = txs.filter((t) => isCandidate(t) && t.kind === 'income' && loan.keys.has(t.account as string));
  for (const t of txs) {
    if (!isCandidate(t) || t.kind === 'income' || loan.keys.has(t.account as string)) continue;
    const cp = normalizeAccountNumber(t.counterpartyAccountNumber);
    if ((cp && loan.numbers.has(cp)) || loanIncomes.some((i) => sameSum(i, t) && withinWindow(t, i))) {
      out.add(t.id);
    }
  }
  return out;
}

/**
 * Return the ids of transactions that are legs of a detected internal transfer
 * (both the outgoing and incoming side). Empty when nothing matches.
 */
export function findInternalTransferIds(txs: DailyTransaction[]): Set<string> {
  return findInternalTransfers(txs).ids;
}

/**
 * The detected internal transfers: every leg's id, and for each leg whose other
 * leg was found, that partner's id (both directions). A row matched by account
 * number alone, with no partner row imported, has no entry in `partner`.
 * Rows in `skip` take no part in matching (no leg, no rival, no candidate), but
 * still tell which account numbers are the user's own.
 */
export function findInternalTransfers(
  txs: DailyTransaction[],
  skip?: ReadonlySet<string>,
): { ids: Set<string>; partner: Map<string, string> } {
  const matched = new Set<string>();
  const partner = new Map<string, string>();
  const pair = (a: string, b: string) => { partner.set(a, b); partner.set(b, a); };
  const loan = loanAccountsOf(txs);
  const onLoan = (t: DailyTransaction) => loan.keys.has(t.account as string);
  // Loan rows stay in these pools for the equal-amount pass, where a payment
  // into a loan account still makes an ambiguous match ambiguous.
  const inPlay = (t: DailyTransaction) => isCandidate(t) && !skip?.has(t.id);
  const expenses = txs.filter((t) => inPlay(t) && t.kind !== 'income');
  const incomes = txs.filter((t) => inPlay(t) && t.kind === 'income');

  // Own-account matching: the user's own account numbers are the ones stamped on
  // their connected rows; a row paying to / receiving from one of those (and not
  // its own account) is a move between the user's accounts. Loan rows are left
  // out, and so is any number of a loan account (a loan row synced before the
  // type was known can still carry it): it must not count as own.
  const numbered = [...expenses, ...incomes].filter((t) => !onLoan(t));
  // Each own number also maps to the row keys of its account, so a row of that
  // account synced before numbers were stamped can still be the partner leg.
  const own = new Map<string, Set<string>>();
  for (const t of txs) {
    if (!isCandidate(t) || onLoan(t)) continue;
    const n = normalizeAccountNumber(t.accountNumber);
    if (!n || loan.numbers.has(n)) continue;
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
  const pairByNumber = (t: DailyTransaction, fits: (otherNumber: string, mine: string) => boolean) => {
    const isIncome = t.kind === 'income';
    if ((isIncome ? usedIncome : usedExpense).has(t.id)) return;
    const mine = normalizeAccountNumber(t.accountNumber);
    const cp = normalizeAccountNumber(t.counterpartyAccountNumber);
    const usedPool = isIncome ? usedExpense : usedIncome;
    const partners = numbered.filter(
      (p) => {
        const pn = normalizeAccountNumber(p.accountNumber);
        return (
          (p.kind === 'income') !== isIncome &&
          !usedPool.has(p.id) &&
          fits(normalizeAccountNumber(p.counterpartyAccountNumber), mine) &&
          (pn ? pn === cp : own.get(cp)?.has(p.account as string) === true) &&
          sameSum(p, t) &&
          withinWindow(t, p)
        );
      },
    );
    if (partners.length === 1) {
      (isIncome ? usedIncome : usedExpense).add(t.id);
      usedPool.add(partners[0].id);
      matched.add(partners[0].id);
      pair(t.id, partners[0].id);
    }
  };
  for (const t of byNumber) pairByNumber(t, (other, mine) => !other || other === mine);
  // A card bill is the exception: it is paid to the issuer's collection account,
  // so the payment out names an account that isn't the user's, while the row on
  // the card names the account that paid. Runs last, so a payment that names the
  // card itself is taken first.
  for (const t of byNumber) {
    if (t.kind === 'income' && t.accountType === 'CARD') {
      pairByNumber(t, (other) => !own.has(other) && !loan.numbers.has(other));
    }
  }

  if (!expenses.length || !incomes.length) return { ids: matched, partner };

  // Candidate incomes for an expense: same amount, a DIFFERENT account, within
  // the window, not already claimed. A purchase has none: 500 kr at a shop and
  // 500 kr from a friend are not one move. Two rows only look like a purchase:
  //   - a card bill from a chain ("Coop Mastercard"): money into a card is its
  //     payment, unless that row names a shop too (then it is a refund);
  //   - the user's own name when it is also a shop's: both legs carry it.
  const text = (t: DailyTransaction) => normalizeMatchText(t.merchant || t.description);
  const cards = new Set(txs.filter((t) => t.accountType === 'CARD').map((t) => t.account));
  const paysFor = (i: DailyTransaction, e: DailyTransaction) => cards.has(i.account)
    ? !isPurchase(i)
    : text(i) === text(e) || (saysTransfer(i) && text(i).includes(text(e)));
  const candidatesFor = (e: DailyTransaction) => {
    const found = incomes.filter(
      (i) =>
        !usedIncome.has(i.id) &&
        !matched.has(i.id) &&
        i.account !== e.account &&
        sameSum(i, e) &&
        withinWindow(e, i),
    );
    return found.length > 0 && isPurchase(e) ? found.filter((i) => paysFor(i, e)) : found;
  };
  for (const e of expenses) {
    if (matched.has(e.id)) continue; // already proven by account number
    if (!Number.isFinite(dayNumber(e.date))) continue;
    const candidates = candidatesFor(e);
    // Exactly one unambiguous counterpart → treat as an internal transfer.
    // Zero or several (can't tell which) → leave it in the spend numbers.
    if (candidates.length !== 1) continue;
    const i = candidates[0];
    // Money into a loan account is debt service, never a transfer. The loan leg
    // stays a candidate above, so a payment that could be it is ambiguous.
    if (onLoan(i)) continue;
    // Another open expense that can only be this income makes the pair a
    // guess: two payments, one deposit, and no way to tell which one moved.
    // A purchase is no rival of a row that is none. Cheap checks first, so the
    // candidate scan runs only for near twins.
    const rival = expenses.some((x) => {
      if (x.id === e.id || matched.has(x.id) || !sameSum(x, i) || x.account === i.account || !withinWindow(x, i)) return false;
      const c = candidatesFor(x);
      return c.length === 1 && c[0].id === i.id && (isPurchase(e) || !isPurchase(x));
    });
    if (!rival) {
      usedIncome.add(i.id);
      matched.add(e.id);
      matched.add(i.id);
      pair(e.id, i.id);
    }
  }
  return { ids: matched, partner };
}
