// Per-change revision history: what one save changed, and reverting just that.
//
// A revision records the top-level keys it changed. Its "before" is the blob of
// the revision it was saved on top of. Undoing it is a three-way merge against
// the current blob: a touched value goes back to `before` only if it still
// equals what that save wrote (`after`). If anything changed it since, the undo
// refuses rather than overwrite the newer edit. Arrays of uniquely-id'd rows,
// arrays of plain values (sets like deletedBankIds) and plain objects are merged
// per row / element / field, so undoing one transaction edit survives a later
// bank sync adding other rows. In the lists of ROW_LINKS a row that was edited is
// merged per field too, so it keeps what was changed in its other fields since.
// Pure: no DB, no Express — tested in revert.test.js.

const { isMonthKey, migrateMortgageBalance } = require('./mortgageSlices');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Structural equality, independent of object key order. */
function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** The top-level keys that differ between two blobs (a missing blob counts as empty). */
function changedKeys(prev, next) {
  const p = isObj(prev) ? prev : {};
  const n = isObj(next) ? next : {};
  return [...new Set([...Object.keys(p), ...Object.keys(n)])].filter((k) => !deepEqual(p[k], n[k]));
}

/** Rows that can be merged by id: objects whose string ids are unique within the array. */
const isIdRows = (v) =>
  Array.isArray(v) && v.every((r) => isObj(r) && typeof r.id === 'string') && new Set(v.map((r) => r.id)).size === v.length;

/** Arrays of distinct scalars, merged as sets. */
const isScalarSet = (v) => Array.isArray(v) && v.every(isScalar) && new Set(v).size === v.length;

/**
 * The lists whose edited rows are merged per field, with the fields that say what
 * another one means: when the save changed one field of a `groups` entry, none of
 * the entry may have changed since. A field can be in more than one. `follow` names
 * fields that describe another one: they go back with it, whatever they are now.
 * `serialGroups` count too when the row is a serial loan before or after the save. A
 * row in any other list is one value.
 */
const ROW_LINKS = {
  dailyTransactions: {
    groups: [
      ['amount', 'originalAmount', 'originalCurrency'], // the kroner of an amount in another currency
      ['amount', 'outlayRefund'], // how much of it was paid back
      ['pending', 'replacedPending'],
      ['kind', 'category', 'categorySource'], // the category 'income' is only for money in
      ['description', 'category', 'categorySource'], // the app sets the category from the text
      ['kind', 'segment', 'outlayRefund', 'outlayOptOut'],
    ],
    // A sync stamps these for the row's account (bank.stampAccountTypes).
    follow: { account: ['accountType', 'accountName', 'bank', 'accountNumber'] },
  },
  fixedExpenses: {
    groups: [
      ['category', 'match', 'rollover'],
      // The whole instalment or the user's part of it, worked out from a serial loan or
      // not, and the last month that moved it.
      ['amount', 'mortgagePaymentScope', 'followsLoan', 'lastPostedMonth'],
      // The loan it pays, and which months it has paid.
      ['destinationKind', 'debtId', 'mortgagePaymentScope', 'automationPaused', 'followsLoan', 'lastPostedMonth', 'uncoveredMonths', 'moved', 'movedCharged'],
    ],
  },
  savings: {
    groups: [
      ['mode', 'percent', 'amount', 'lastPostedMonth', 'postedAmount'],
      ['destinationKind', 'savingsAccountId', 'accountNumber', 'bufferTargetAmount', 'paused', 'lastPostedMonth', 'postedAmount'],
    ],
  },
  savingsAllocations: { groups: [['mode', 'percent', 'amount'], ['destinationKind', 'savingsAccountId', 'debtId']] },
  debts: {
    groups: [
      ['type', 'revolving', 'bankAccount', 'balance', 'loanType'], // a linked card's balance follows its rows, a posted one the loan type
      ['type', 'revolving', 'creditLimit'],
      ['revolving', 'bankAccount', 'closingDay', 'paymentDay'],
      // No interest on a card paid in full, and a balance has had interest added at the rate.
      ['type', 'revolving', 'rate', 'rateHistory', 'loanType', 'rateUnknown', 'interestFreeUntil', 'balance'],
      ['revolving', 'minPayment', 'loanType', 'minPaymentUnknown', 'interestFreeUntil'],
    ],
    // A serial loan's payment is worked out again from the balance and the rate.
    serialGroups: [['minPayment', 'balance', 'rate', 'rateHistory']],
  },
  jobs: { groups: [['startDate', 'endDate']] },
  salaries: { groups: [['jobId', 'effectiveDate', 'changeType']] },
  bonuses: { groups: [['type', 'jobId', 'holidayPay'], ['type', 'includeInBudget']] }, // a commission has a job, and is in the budget unless told not to
  overtime: { groups: [['hours', 'amount']] },
  billedHours: { groups: [['jobId', 'rate']] }, // the rate is the job's to start with
  residences: { groups: [['moveInDate', 'moveOutDate', 'salePrice'], ['propertyType', 'purchasePrice', 'jointDebtShare']] },
  goals: { groups: [['source', 'manualCurrent', 'savingsAccountId']] },
};

/** The same for the fields of a plain object: groups that are taken back together. */
const OBJECT_GROUPS = {
  homeowner: [
    // The interest on the loan before this one, until the month this one started.
    ['startDate', 'priorLoanInterest'],
    // A completed move (`loanSince`) puts another loan in the same fields.
    ...['priorLoanInterest', 'rente', 'rateHistory', 'notifiedRate', 'notifiedRateFrom', 'loanType', 'nedbetalingstid', 'termingebyr', 'originalLoanAmount', 'startDate']
      .map((f) => ['loanSince', f]),
  ],
};

/** What the payment of an expense's loan is worked out from, and the path of its loan type. */
function loanOf(blob, e) {
  const pick = (o, fields) => fields.map((f) => (isObj(o) ? o[f] : undefined));
  if (e.destinationKind === 'mortgage') {
    const { homeowner: h, assets } = blob;
    return {
      path: 'homeowner.loanType', serial: isObj(h) && h.loanType === 'serial',
      basis: [...pick(h, ['loanType', 'rente', 'notifiedRate', 'notifiedRateFrom', 'nedbetalingstid', 'termingebyr']), ...pick(assets, ['houseDebt', 'coOwners'])],
    };
  }
  const debt = Array.isArray(blob.debts) ? blob.debts.find((d) => isObj(d) && d.id === e.debtId) : undefined;
  return {
    path: `debts[${e.debtId}].loanType`, serial: isObj(debt) && debt.loanType === 'serial',
    basis: pick(debt, ['loanType', 'type', 'revolving', 'balance', 'rate', 'rateUnknown', 'minPayment', 'interestFreeUntil']),
  };
}

/**
 * The amount of an expense that follows a serial loan (`followsLoan`) is worked out from
 * that loan, which is in another list. So an undo of the loan alone is a conflict when the
 * expense was set to follow it, stopped, or got its amount, since; and an expense does not follow
 * again on a loan that became an annuity since.
 */
function followerConflicts(current, after, out) {
  const rows = (b) => (Array.isArray(b.fixedExpenses) ? b.fixedExpenses.filter(isObj) : []);
  const find = (b, id) => rows(b).find((e) => e.id === id) || {};
  return rows(out).flatMap((e) => {
    const [now, saved] = [find(current, e.id), find(after, e.id)];
    // Also one that stopped following since: its fixed amount is the loan's payment then.
    if (![e, saved].some((x) => x.followsLoan === true)) return [];
    const [loan, was] = [loanOf(out, e), loanOf(current, e)];
    if (e.followsLoan === true && now.followsLoan !== true) return loan.serial ? [] : [loan.path];
    const since = ['followsLoan', 'amount'].find((f) => now[f] === e[f] && !deepEqual(now[f], saved[f]));
    return since && !deepEqual(loan.basis, was.basis) ? [`fixedExpenses[${e.id}].${since}`] : [];
  });
}

/** One edited row with the save's change taken back, or null when that part changed since. */
function revertRow(links, current, after, before) {
  if (deepEqual(current, after)) return before;
  if (!links) return null;
  const changed = changedKeys(before, after);
  const serial = [before, after].some((r) => r.loanType === 'serial');
  const together = [...links.groups, ...(serial ? links.serialGroups || [] : [])].filter((g) => g.some((f) => changed.includes(f))).flat();
  if ([...changed, ...together].some((f) => !deepEqual(current[f], after[f]))) return null;
  const followers = Object.entries(links.follow || {}).filter(([f]) => changed.includes(f)).flatMap(([, f]) => f);
  const row = { ...current };
  for (const f of [...changed, ...followers]) {
    if (before[f] === undefined) delete row[f];
    else row[f] = before[f];
  }
  return row;
}

/**
 * Three-way revert of one value. Returns { value, absent, conflicts } where
 * `conflicts` lists the paths that changed since the save (empty = clean), and
 * `skipped` the ids of edited rows left out because they were deleted since.
 */
function revertValue(path, current, after, before) {
  if (deepEqual(current, after)) return { value: before, absent: before === undefined, conflicts: [] };
  // The value is gone now but the save left one: something deleted it since.
  // Rebuilding it from a partial merge would resurrect half an object.
  if (current === undefined) return { conflicts: [path] };

  const empty = Array.isArray(current) ? [] : {};
  const aft = after ?? empty;
  const bef = before ?? empty;

  if (isIdRows(current) && isIdRows(aft) && isIdRows(bef)) {
    const byId = (rows) => new Map(rows.map((r) => [r.id, r]));
    const curM = byId(current);
    const aftM = byId(aft);
    const befM = byId(bef);
    const touched = [...new Set([...aftM.keys(), ...befM.keys()])].filter((id) => !deepEqual(aftM.get(id), befM.get(id)));
    // A transaction deleted since stays deleted, beside others to undo. In any other
    // list the rows can make one sum (a balance moved to another debt, shares of
    // 100 %), so there it is a conflict.
    const gone = new Set(path === 'dailyTransactions' ? touched.filter((id) => aftM.has(id) && !curM.has(id)) : []);
    if (gone.size === touched.length) gone.clear();
    const reverted = new Map(); // id -> the row, or undefined for one the save added
    const conflicts = [];
    for (const id of touched) {
      if (gone.has(id)) continue;
      const [cur, a, b] = [curM.get(id), aftM.get(id), befM.get(id)];
      const row = cur && a && b ? revertRow(ROW_LINKS[path], cur, a, b) : deepEqual(cur, a) ? b : null;
      if (row === null) conflicts.push(`${path}[${id}]`);
      else reverted.set(id, row);
    }
    if (conflicts.length) return { conflicts };
    const value = current.flatMap((r) => (reverted.has(r.id) ? (reverted.get(r.id) ? [reverted.get(r.id)] : []) : [r]));
    // Rows the save deleted come back at their old position (clamped).
    for (const id of touched) {
      if (befM.has(id) && !curM.has(id) && !gone.has(id)) {
        value.splice(Math.min(bef.findIndex((r) => r.id === id), value.length), 0, befM.get(id));
      }
    }
    return { value, absent: false, conflicts: [], skipped: [...gone].filter((id) => befM.has(id)) };
  }

  if (isScalarSet(current) && isScalarSet(aft) && isScalarSet(bef)) {
    const aftS = new Set(aft);
    const befS = new Set(bef);
    const curS = new Set(current);
    const added = aft.filter((x) => !befS.has(x));
    const removed = bef.filter((x) => !aftS.has(x));
    const conflicts = [...added.filter((x) => !curS.has(x)), ...removed.filter((x) => curS.has(x))].map((x) => `${path}[${x}]`);
    if (conflicts.length) return { conflicts };
    const addedS = new Set(added);
    return { value: [...current.filter((x) => !addedS.has(x)), ...removed], absent: false, conflicts: [] };
  }

  if (isObj(current) && isObj(aft) && isObj(bef)) {
    const touched = [...new Set([...Object.keys(aft), ...Object.keys(bef)])].filter((k) => !deepEqual(aft[k], bef[k]));
    const together = (OBJECT_GROUPS[path] || []).filter((g) => g.some((k) => touched.includes(k))).flat();
    const conflicts = [...new Set([...touched, ...together])].filter((k) => !deepEqual(current[k], aft[k])).map((k) => `${path}.${k}`);
    if (conflicts.length) return { conflicts };
    const value = { ...current };
    for (const k of touched) {
      if (bef[k] === undefined) delete value[k];
      else value[k] = bef[k];
    }
    return { value, absent: false, conflicts: [] };
  }

  return { conflicts: [path] };
}

/**
 * Revert one revision's change on the current blob. `afterBlob` is the blob as
 * that revision saved it, `beforeBlob` the blob it was saved on top of, `keys`
 * the top-level keys it changed. Returns { blob, skipped } on success (`skipped`:
 * see revertValue) or { conflicts } (paths changed since) without touching anything.
 */
function revertChange(currentBlob, afterBlob, beforeBlob, keys) {
  // Undo works on revisions as the app shows them: all three blobs go through
  // the load migration of the mortgage balance first (server/mortgageSlices.js).
  // A balance the migration rewrote (old homeowner/transition copies, a drifted
  // Assets copy nobody saw) is then compared as the user saw it, so hidden
  // copies never conflict and undo restores the balance that was shown. Keys
  // the migration alone makes differ (the balance moving into assets) join the
  // change.
  // The dates the load stamps on an undated balance or loan term are not user
  // edits, so a stamp is taken back out: a date missing before the revision
  // stays missing (the next load stamps it again). A date missing in what the
  // revision saved, where the load would stamp one and the blob before it had
  // one, matches whatever date the current blob holds: the one the load after
  // that save stamped.
  const homeownerOf = (b) => (isObj(b.homeowner) ? b.homeowner : {});
  const ownerMode = (b) => b.housingMode === 'homeowner' || b.housingMode === 'transitioning';
  const loadStamps = {
    currentMortgageBalanceAsOf: (b) => ownerMode(b) && !isMonthKey(homeownerOf(b).currentMortgageBalanceAsOf),
    nedbetalingstidAsOf: (b) => homeownerOf(b).nedbetalingstid > 0 && !homeownerOf(b).nedbetalingstidAsOf,
  };
  const dates = (b) => Object.fromEntries(Object.keys(loadStamps).map((f) => [f, homeownerOf(b)[f]]));
  const afterDates = Object.fromEntries(Object.entries(loadStamps).map(([f, stamps]) => [f,
    stamps(afterBlob) && homeownerOf(beforeBlob)[f] !== undefined ? homeownerOf(currentBlob)[f] : homeownerOf(afterBlob)[f]]));
  const migrate = (raw, keep) => {
    // The migration reads the slices as objects; leave a malformed blob as it is.
    if (!['assets', 'homeowner', 'transition'].every((k) => raw[k] == null || typeof raw[k] === 'object')) return raw;
    const b = migrateMortgageBalance(raw, 'stamp'); // any stamp it writes is replaced next
    if (!isObj(b.homeowner)) return b;
    const h = { ...b.homeowner };
    for (const [f, v] of Object.entries(keep)) {
      if (v === undefined) delete h[f];
      else h[f] = v;
    }
    return { ...b, homeowner: h };
  };
  const current = migrate(currentBlob, dates(currentBlob));
  const before = migrate(beforeBlob, dates(beforeBlob));
  const after = migrate(afterBlob, afterDates);
  const allKeys = [...new Set([...keys, ...changedKeys(before, after)])];
  const out = { ...current };
  const conflicts = [];
  const skipped = [];
  for (const k of allKeys) {
    const r = revertValue(k, current[k], after[k], before[k]);
    if (r.conflicts.length) {
      conflicts.push(...r.conflicts);
      continue;
    }
    skipped.push(...(r.skipped || []));
    if (r.absent) delete out[k];
    else out[k] = r.value;
  }
  if (!conflicts.length) conflicts.push(...followerConflicts(current, after, out));
  return conflicts.length ? { conflicts } : { blob: out, skipped };
}

module.exports = { deepEqual, changedKeys, revertChange };
