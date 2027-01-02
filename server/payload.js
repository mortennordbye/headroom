// Minimal shape check so a stray/garbage POST can't overwrite the single data
// row with junk (`[]`, `42`, undefined body from a missing JSON content-type).
// Not a full schema — just enough to reject anything that clearly isn't the
// finance blob. Acts as a corruption firewall.
const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMonthKey = (v) => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
// 'yyyy-MM' → kr a loan payment put toward a month's interest it did not cover.
const isUncoveredMonths = (v) => isPlainObject(v)
  && Object.entries(v).every(([m, kr]) => isMonthKey(m) && typeof kr === 'number' && Number.isFinite(kr) && kr >= 0);
// By loan ('mortgage' or 'debt:<id>'): the stamp of paydown expenses that left it.
const isDepartedPaydowns = (v) => isPlainObject(v)
  && Object.entries(v).every(([loan, s]) => (loan === 'mortgage' || /^debt:.+$/.test(loan))
    && isPlainObject(s) && isMonthKey(s.lastPostedMonth)
    && (s.uncoveredMonths === undefined || isUncoveredMonths(s.uncoveredMonths))
    // Optional: a plan paydown's stamp, and the kr it moved per month (same shape).
    && (s.extraPrincipal === undefined || typeof s.extraPrincipal === 'boolean')
    && (s.moved === undefined || isUncoveredMonths(s.moved))
    && (s.movedCharged === undefined || isUncoveredMonths(s.movedCharged)));

// Optional import reminder settings (src/lib/reminders.ts sanitizes the values
// on load); here only the outer shape, so junk can't replace it.
const isReminders = (v) => isPlainObject(v)
  && ['items', 'snoozedUntil', 'skipped'].every((k) => v[k] === undefined || isPlainObject(v[k]));

// Optional companies the user owns (src/lib/company/companies.ts sanitizes the values
// on load); here only the outer shape and a size cap, so junk can't replace it.
const isStructure = (v) => isPlainObject(v)
  && ['companies', 'others', 'links'].every((k) => Array.isArray(v[k]) && v[k].length <= 1000 && v[k].every(isPlainObject));
// Plans (optional): at most 50 structures of the same shape, each with a string id.
const isCompanies = (v) => isStructure(v)
  && (v.plans === undefined || (Array.isArray(v.plans) && v.plans.length <= 50
    && v.plans.every((p) => isStructure(p) && typeof p.id === 'string')));

// The companies' summary kept on assets: three finite numbers.
const isCompaniesSummary = (v) => isPlainObject(v)
  && ['value', 'wealthShares', 'wealthOther'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k]));

// Optional; null = nothing imported. Settlements are an array of per-year rows.
const isSkatteetaten = (v) => v === null || (isPlainObject(v)
  && typeof v.importedAt === 'string'
  && Array.isArray(v.settlements)
  && v.settlements.every((s) => isPlainObject(s) && Number.isInteger(s.year)
    && ['income', 'withheld', 'assessedTax'].every((k) => typeof s[k] === 'number' && Number.isFinite(s[k]))));

// Parts of the buffer set aside for known costs: { id, label, amount ≥ 0, until?: 'YYYY-MM' }.
const isBufferEarmarks = (v) => Array.isArray(v) && v.every((e) => isPlainObject(e)
  && typeof e.id === 'string' && typeof e.label === 'string'
  && typeof e.amount === 'number' && Number.isFinite(e.amount) && e.amount >= 0
  && (e.until === undefined || isMonthKey(e.until)));

// Optional pension from abroad (src/lib/foreignPension.ts): the shape and ranges it stores.
const isNumberIn = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isForeignPension = (f) => isPlainObject(f)
  && typeof f.id === 'string' && f.id !== '' && typeof f.name === 'string' && typeof f.country === 'string'
  && ['account', 'income'].includes(f.kind)
  && isNumberIn(f.amount, 0, Infinity)
  && isNumberIn(f.startAge, 50, 80)
  && ['pension', 'free', 'percent'].includes(f.tax)
  && (f.per === undefined || ['month', 'year'].includes(f.per))
  && (f.growthRate === undefined || isNumberIn(f.growthRate, 0, 12))
  && (f.payoutYears === undefined || isNumberIn(f.payoutYears, 1, 40))
  && (f.taxPct === undefined || isNumberIn(f.taxPct, 0, 100))
  && (f.inWealthTax === undefined || typeof f.inWealthTax === 'boolean')
  && (f.currency === undefined || typeof f.currency === 'string')
  && (f.foreignAmount === undefined || isNumberIn(f.foreignAmount, 0, Infinity));
const isForeignPensions = (v) => Array.isArray(v) && v.length <= 50 && v.every(isForeignPension);

// Optional on a bank row: what the bank sent in another currency, and which
// pending row it replaced. On any row: the other party's account number.
const isTransaction = (t) => !isPlainObject(t) || (
  (t.originalAmount === undefined) === (t.originalCurrency === undefined)
  && (t.originalAmount === undefined || (Number.isFinite(t.originalAmount) && t.originalAmount >= 0))
  && (t.originalCurrency === undefined || (typeof t.originalCurrency === 'string' && /^[A-Z]{3}$/.test(t.originalCurrency)))
  && (t.replacedPending === undefined || typeof t.replacedPending === 'string')
  && (t.counterpartyAccountNumber === undefined || typeof t.counterpartyAccountNumber === 'string'));
// Optional user profile (src/lib/profile.ts reads an unknown choice as unset);
// here the outer shape, and that the two tax figures are usable numbers.
const isProfile = (v) => isPlainObject(v)
  && (v.civilStatus === undefined || ['single', 'married'].includes(v.civilStatus))
  && (v.spouseNetWealth === undefined || (typeof v.spouseNetWealth === 'number' && Number.isFinite(v.spouseNetWealth)))
  && (v.interestSharePct === undefined || (typeof v.interestSharePct === 'number' && v.interestSharePct >= 0 && v.interestSharePct <= 100));
// The co-owner marked as the spouse. The app only stores true.
const isSpouseMark = (c) => !isPlainObject(c) || c.spouse === undefined || typeof c.spouse === 'boolean';

// Hours billed to a client per job and month: { id, jobId, periodMonth, hours ≥ 0, rate ≥ 0 }.
const isAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isBilledHours = (v) => Array.isArray(v) && v.every((r) => isPlainObject(r)
  && typeof r.id === 'string' && typeof r.jobId === 'string' && isMonthKey(r.periodMonth)
  && isAmount(r.hours) && isAmount(r.rate));
// Optional loan type, on the mortgage, the planned loan and a debt.
const isLoanType = (v) => v === undefined || v === 'annuity' || v === 'serial';
// The earlier rates of the mortgage or a debt: { ratePct >= 0, until: 'YYYY-MM' }.
const isRateHistory = (v) => Array.isArray(v) && v.length <= 600 && v.every((r) => isPlainObject(r)
  && typeof r.ratePct === 'number' && Number.isFinite(r.ratePct) && r.ratePct >= 0 && isMonthKey(r.until));

// Optional on the mortgage: the interest on the loan before a move, with its year.
const isPriorLoanInterest = (v) => isPlainObject(v) && Number.isInteger(v.year)
  && typeof v.amount === 'number' && Number.isFinite(v.amount) && v.amount >= 0;

// How the owner uses a second home, for its tax. Every field is optional.
const SECOND_HOME_ENUMS = { homeUse: ['let', 'own', 'holiday'], letTerm: ['long', 'short'], letScope: ['part', 'whole'] };
const SECOND_HOME_MAX = { ownSharePct: 100, letMonths: 12, livedMonths: 24, holidayYears: 8 };
const isSecondHomeUse = (s) => !isPlainObject(s) || (
  Object.entries(SECOND_HOME_ENUMS).every(([k, values]) => s[k] === undefined || values.includes(s[k]))
  && Object.entries(SECOND_HOME_MAX).every(([k, max]) => s[k] === undefined || (isAmount(s[k]) && s[k] <= max))
  && (s.wealthTaxFromBalances === undefined || typeof s.wealthTaxFromBalances === 'boolean'));
// What the user said to take out of a month's recorded net worth: { month: { debt?, coOwners? } }, kr.
const isKr = (v) => typeof v === 'number' && Number.isFinite(v);
const isHistoryDeductions = (v) => isPlainObject(v)
  && Object.entries(v).every(([m, d]) => isMonthKey(m) && isPlainObject(d)
    && (d.debt === undefined || isAmount(d.debt)) && (d.coOwners === undefined || isKr(d.coOwners))
    && (d.ownPct === undefined || isAmount(d.ownPct)) && (d.debtPct === undefined || isAmount(d.debtPct)));
// A stored month whose debts are an estimate the user confirmed. The app only stores true.
const isSnapshots = (v) => !isPlainObject(v)
  || Object.values(v).every((s) => !isPlainObject(s) || s.debtsEstimated === undefined || typeof s.debtsEstimated === 'boolean');

function isValidFinancePayload(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  // Expect the core domain keys the client always persists.
  return (
    typeof body.income === 'number' &&
    typeof body.assets === 'object' && body.assets !== null &&
    // Optional; older blobs don't carry it.
    (body.assets.bsuTotalDeposited === undefined || (
      typeof body.assets.bsuTotalDeposited === 'number'
      && Number.isFinite(body.assets.bsuTotalDeposited) && body.assets.bsuTotalDeposited >= 0
    )) &&
    // Optional; the portfolio's account type and deposits left, typed in by the user.
    (body.assets.portfolioAccountType === undefined || ['aksjesparekonto', 'ordinary'].includes(body.assets.portfolioAccountType)) &&
    (body.assets.portfolioDeposits === undefined || (
      typeof body.assets.portfolioDeposits === 'number'
      && Number.isFinite(body.assets.portfolioDeposits) && body.assets.portfolioDeposits >= 0
    )) &&
    (body.assets.portfolioDepositsAsOf === undefined || (
      typeof body.assets.portfolioDepositsAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.assets.portfolioDepositsAsOf)
    )) &&
    // Optional; older blobs don't carry it.
    (body.assets.bsuUsed === undefined || typeof body.assets.bsuUsed === 'boolean') &&
    // Optional; older blobs don't carry it.
    (body.assets.departedPaydowns === undefined || isDepartedPaydowns(body.assets.departedPaydowns)) &&
    // Optional; older blobs don't carry it.
    (body.assets.bufferEarmarks === undefined || isBufferEarmarks(body.assets.bufferEarmarks)) &&
    (body.assets.companies === undefined || isCompaniesSummary(body.assets.companies)) &&
    (!Array.isArray(body.assets.coOwners) || body.assets.coOwners.every(isSpouseMark)) &&
    (!isPlainObject(body.pension) || body.pension.foreignPensions === undefined || isForeignPensions(body.pension.foreignPensions)) &&
    (body.profile === undefined || body.profile === null || isProfile(body.profile)) &&
    // Optional; older blobs don't carry them.
    isLoanType(body.homeowner?.loanType) && isLoanType(body.loan?.loanType) &&
    (body.homeowner?.rateHistory === undefined || isRateHistory(body.homeowner.rateHistory)) &&
    (body.homeowner?.priorLoanInterest === undefined || isPriorLoanInterest(body.homeowner.priorLoanInterest)) &&
    (!Array.isArray(body.debts) || body.debts.every((d) => isLoanType(d?.loanType)
      && (d?.rateHistory === undefined || isRateHistory(d.rateHistory)))) &&
    (!Array.isArray(body.secondHomeScenarios) || body.secondHomeScenarios.every((s) => isLoanType(s?.loanType))) &&
    Array.isArray(body.fixedExpenses) &&
    // Optional per expense; older blobs don't carry it.
    body.fixedExpenses.every((e) => typeof e !== 'object' || e === null || e.uncoveredMonths === undefined
      || isUncoveredMonths(e.uncoveredMonths)) &&
    // Optional per expense: what a plan paydown moved free of interest (same shape).
    body.fixedExpenses.every((e) => typeof e !== 'object' || e === null || e.moved === undefined
      || isUncoveredMonths(e.moved)) &&
    // Optional per expense: what a loan expense moved in months whose interest was paid.
    body.fixedExpenses.every((e) => typeof e !== 'object' || e === null || e.movedCharged === undefined
      || isUncoveredMonths(e.movedCharged)) &&
    // Optional per expense: envelope rollover switch.
    body.fixedExpenses.every((e) => typeof e !== 'object' || e === null || e.rollover === undefined
      || typeof e.rollover === 'boolean') &&
    // Optional per expense: the amount follows a serial loan.
    body.fixedExpenses.every((e) => typeof e !== 'object' || e === null || e.followsLoan === undefined
      || typeof e.followsLoan === 'boolean') &&
    Array.isArray(body.dailyTransactions) && body.dailyTransactions.every(isTransaction) &&
    (body.skatteetaten === undefined || isSkatteetaten(body.skatteetaten)) &&
    // Optional; older blobs don't carry it.
    (body.billedHours === undefined || isBilledHours(body.billedHours)) &&
    // Optional per job: the client's hourly rate and the commission percent.
    (!Array.isArray(body.jobs) || body.jobs.every((j) => !isPlainObject(j)
      || ['billingRate', 'commissionPct'].every((k) => j[k] === undefined || typeof j[k] === 'number'))) &&
    (!Array.isArray(body.secondHomeScenarios) || body.secondHomeScenarios.every(isSecondHomeUse)) &&
    // Optional; older blobs don't carry it.
    (body.netWorthHistoryDeductions === undefined || isHistoryDeductions(body.netWorthHistoryDeductions)) &&
    isSnapshots(body.balanceSnapshots) &&
    (body.reminders === undefined || isReminders(body.reminders)) &&
    (body.companies === undefined || isCompanies(body.companies)) &&
    // Optional; older blobs don't carry it. Field path → month the user set it.
    (body.touched === undefined || (isPlainObject(body.touched)
      && Object.values(body.touched).every(isMonthKey))) &&
    (body.deletedBankTombstones === undefined || (
      Array.isArray(body.deletedBankTombstones)
      && body.deletedBankTombstones.every((t) => typeof t === 'object' && t !== null && typeof t.id === 'string')
    ))
  );
}

module.exports = { isValidFinancePayload };
