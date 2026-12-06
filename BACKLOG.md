# Backlog

Known gaps agreed to leave for later. Each entry says what, why it was deferred, what would
unblock it, and where the code lives. When an item is finished, remove it. Shipped history lives
in git and the CHANGELOG, not here.

## Calculations and money figures

- **Securities moved into an ASK are not counted as deposits.** The transactions parser drops every
  row with a security, so a transfer of funds into an aksjesparekonto is missing from its net
  deposits, and the gain taken from them is too high. **Why deferred**: counting them needs a new
  flow kind in the persisted `flows` rows. **Unblock**: store security transfers in as deposits at
  their value, or mark the account's deposits as unknown when such rows exist. **Where**:
  `flowRow` in `src/lib/holdings/nordnetTransactions.ts`, `src/lib/holdings/flows.ts`.
- **One ASK with unknown deposits freezes the whole portfolio gain.** When an aksjesparekonto's
  deposits are unknown, the import does not change Urealisert gevinst at all, so the value-minus-cost
  gain of a plain depot in the same portfolio is not updated either. **Why deferred**: updating only
  the depot part needs the last ASK part, which is not stored. **Unblock**: store the gain per
  account in `applied`, and update the parts that are known. **Where**: `portfolioGain` and
  `nextHoldingsState` in `src/lib/holdings/model.ts`.
- **Wealth tax simplifications.** Single-person bunnfradrag (no spousal doubling), the forecast
  splits financial assets by today's shares-vs-other ratio, and Pengestrøm shows no wealth-tax
  line. Documented in code. **Where**:
  `calcWealthTax` in `src/lib/norwegianTax.ts`, `src/lib/forecastProjection.ts`.
- **Spouses.** Married co-owners get a doubled bunnfradrag and can split rentefradrag freely; the
  app models one person. **Unblock**: an issue covering a marital-status field. **Where**:
  `src/lib/norwegianTax.ts`, `annualMortgageInterest` in `src/context/FinanceContext.tsx` and
  `mcp/derive.ts`.
- **The Budget debt-service line disagrees with the debt section.** It sums raw minimums, so it
  leaves out linked extra payments (a 1000 minimum with a linked 3000 shows 1000, Assets uses 3000),
  counts a deferred loan that has nothing due, and counts a revolving line the payoff logic ignores.
  **Why deferred**: all predate the finite guard, and they change a shown figure. **Unblock**: decide
  what the line means, then build it from `withLinkedPayments`. **Where**: `totalMinPayments` in
  `src/lib/debt.ts`, `totalMonthlyDebtService` in `src/pages/BudgetPage.tsx`.
- **A debt with an unknown payment shows as 0.** Loading now fills an absent or unparseable debt
  `minPayment` (and `balance`, `rate`) with 0, and `simulatePayoff` treats a non-finite value as 0,
  so no NaN reaches the payoff maths. But a payment that was never entered still reads as a real 0
  on the debt-service line and in the payoff plan, with no sign that it is missing. **Why
  deferred**: the load-boundary fix was kept small; showing "unknown" needs a UI decision.
  **Unblock**: decide how an unknown payment shows (a marker on the debt row and the debt-service
  line), and keep a flag for it, since after load an absent value and an entered 0 look the same.
  **Where**: `ARRAY_ITEM_REQUIRED` in `src/lib/sanitizePayload.ts`, `totalMinPayments` in
  `src/lib/debt.ts`, `totalMonthlyDebtService` in `src/pages/BudgetPage.tsx`.
- **The MCP does not load through `sanitizePayload`.** `fetchData` in `mcp/client.ts` skips it, so
  a debt with no `rate` reaches `whatIfExtraDebtPayment` as `undefined` and the what-if reads as
  never paid off. `simulatePayoff` is guarded; this path is not. **Why deferred**: running the
  sanitizer in the MCP rewrites every numeric field on each MCP write, wider than the debt fix.
  **Unblock**: guard `rate` and `minPayment` in `whatIfExtraDebtPayment`, or decide to sanitize on
  MCP load. **Where**: `fetchData` in `mcp/client.ts`, `whatIfExtraDebtPayment` in `mcp/derive.ts`.
- **Deferred studielån with a linked expense.** While `interestFreeUntil` is in the future, the
  projections hold a student loan flat, but the paydown automation has no notion of deferment and
  posts a linked expense's payment into it every month, so the Assets balance falls while the
  projection doesn't. Predates the linked-payment projection fix and was left out to keep that
  change small. **Unblock**: decide which side is right (voluntary payments during deferment are
  allowed, so likely the projection should pay a linked expense from month 0 while the minimum
  still waits). **Where**: `simulatePayoff` in `src/lib/debt.ts`, `AutomationState.debts` and the
  debt paydown in `src/lib/automation.ts`.
- **Projections ignore an extra mortgage paydown.** A plan-linked paydown now counts as saving
  and is kept out of the cash a projection saves, because the projection is meant to amortize the
  loan with it. Debts do (`withLinkedPayments`), but the mortgage is still projected at its
  scheduled annuity from today's balance, so the extra principal shows up only as the real
  balance falls month by month. Predates the paydown-as-saving change, which made it more
  visible: a mortgage-paydown user's projected net worth now grows (1 - target%) x paydown a month
  less, since that share of the target moved from cash into the unprojected paydown. **Why
  deferred**: the mortgage projection is a closed-form annuity shared by the Dashboard, Assets,
  Forecast and MCP forecast (and by the rentefradrag in the forecast's tax), so taking extra
  principal means a month-by-month schedule there and its own tests, a change of its own rather
  than part of where the budget counts the paydown. **Unblock**: let the mortgage
  projection take the linked paydown expenses as extra monthly principal, the way
  `withLinkedPayments` does for debts. **Where**: `calcHouseEquityByYear` /
  `calcMortgageBalanceByYear` in `src/lib/calculations.ts`, `forecastMortgage` in
  `src/lib/forecastProjection.ts`, `src/pages/DashboardPage.tsx`, `src/pages/ForecastPage.tsx`,
  `src/pages/AssetPage.tsx`, `forecast` in `mcp/derive.ts`.
- **OTP base, remaining gaps.** Bonuses and overtime are per-user settings and the scheme can
  be linked to one job, but on-call is always counted, the § 5-5 annet ledd bokstav b variant
  (last year's pay as the base) is not modelled, and the job link only narrows bonuses and
  overtime, not fixed salary. Deferred to keep the overtime and job-link fix small. **Unblock**:
  an issue deciding whether to expose on-call and a last-year base as plan options, and whether
  the job link should narrow fixed pay (it would zero the base after a job change unless
  relinked). **Where**: `otpCountedPay` and `otpPensionableIncome` in `src/lib/pension.ts`,
  `src/pages/PensionPage.tsx`, `pensionSummary` in `mcp/derive.ts`.
- **OTP owed share capped at the new share.** The OTP posted record (`otpBonusPostedByYear`)
  never goes below 0, so a rebase after a settings change can only carry an owed share as far
  as the new settings' share to date reaches. A late entry followed by a relink or a dropped
  kind before the next post under-posts: relinking from job A to job B posts 2 500 of the 5 000
  a late A bonus owed. Deferred to keep the setting-change rebase small. **Unblock**: allow a
  negative record, or keep the owed share in a separate carry field that the next posting pays
  out. **Where**: `changeOtpScheme` in `src/lib/pensionAccrual.ts`.
- **OTP bonus room moves with a salary change.** The bonus and overtime share to date is taken
  on the current fixed pay, so near 12G a salary change changes the room retroactively: going
  from 1.5M to 1.4M back-posts about 6 000 of bonus share for months already posted. Predates
  the overtime and job-link work. **Unblock**: rebase `otpBonusPostedByYear` when fixed pay
  changes, as `changeOtpScheme` does for the base settings, or price each month on the pay of
  that month. **Where**: `otpBonusShareToDate` in `src/lib/pension.ts`, `otpBonusDue` and
  `pensionAccrualRules` in `src/lib/pensionAccrual.ts`.
- **An OTP catch-up across two year changes skips the year between.** The bonus record keeps only
  this year and last year, so a catch-up from 2025-10 opened in 2027-02 never settles the 2026
  bonus share, with confirm or decline. Found while checking the declined catch-up. **Why
  deferred**: rare (the app must be closed for over a year) and it changes posted pension figures.
  **Unblock**: let `otpBonusDue` walk every year from the last posted month to now, count the years
  between as tracked from the stamp, and let `addOtpBonusPosted` record them too. **Where**:
  `otpBonusDue` and `addOtpBonusPosted` in `src/lib/pensionAccrual.ts`, `stampPension` in
  `src/lib/automationPlan.ts`.
- **Deleting a job's bonuses holds back later OTP bonus posts.** `otpBonusPostedByYear` keeps the
  OTP share already posted for the deleted job's bonuses and overtime, so the remaining jobs' later
  bonuses this year post nothing until their share passes it. The same happens when one bonus is
  deleted (documented in `pensionAccrual.ts`). **Why deferred**: found in review of the job-delete
  cascade; the fix changes guarded pension maths. **Unblock**: when counted bonus or overtime rows
  are deleted, rebase the record as `changeOtpScheme` does (new share minus the owed part of the old
  share), with a test. **Where**: `removeJob` in `src/context/FinanceContext.tsx`, `deleteJob` in
  `mcp/mutations.ts`, `otpBonusDue` and `changeOtpScheme` in `src/lib/pensionAccrual.ts`.
- **OTP rate change mid-year is not rebased.** Changing `otpEmployerPct` or `otpEmployeePct`
  changes every year's bonus share to date, so the record no longer matches what was posted and
  the next posting back-posts or holds back the difference. Predates the overtime and job-link
  work. **Unblock**: run the same rebase as `changeOtpScheme` when the rate changes. **Where**:
  `changeOtpScheme` in `src/lib/pensionAccrual.ts`, the rate sliders in
  `src/pages/PensionPage.tsx`.
- **Not audited yet**: bank import and categorisation.

- **Parental leave without full pay leaves out holiday pay.** With "full lønn" off, the company
  model gives leave a salary cost of 0. It does not count the holiday pay the employer owes for the
  first 12 (or 15) weeks of leave, so that cost is a little low. With full pay, holiday pay is in the
  person cost. **Why deferred**: kept simple in the first version. **Unblock**: decide how many weeks
  a leave FTE stands for, then add holiday pay on that part. **Where**: `calcCompany` in `src/lib/companyCost.ts`.
- **Company money views: review leftovers from PR 436.** Three small points from the review were
  left out of the merge. (1) Printing the shareable pay view can add blank pages, because the print
  rule hides the rest of the page with `visibility: hidden`, which still takes up space. (2) The
  dividend upward factor sits in `norwegianCalendar.ts`, not with the year-keyed tax values, and the
  `ownersTaxNote` copy hard-codes "22 % × 1,72" beside a year-keyed rate. (3) The salary change %
  and the per-100-kr split are computed in `CompanyPayBlock`, not in `payComparison`, so they have no
  unit tests. **Why deferred**: none changes a stored value, and the PR was already large.
  **Unblock**: nothing; each is a small change with a test. **Where**: `src/index.css`,
  `src/lib/norwegianCalendar.ts`, `src/lib/norwegianTax.ts`, `src/i18n/translations.ts`,
  `src/components/CompanyPayBlock.tsx`, `payComparison` in `src/lib/companyFlow.ts`.

## Income and salary

- **Consultant features.** Commission entries (`CommissionEntry` aggregated in `compByYear`), a
  per-job billing rate with billed-hours snapshots, and a per-job stack in the Total comp chart
  (`compByYear` aggregates globally). **Where**: `src/context/FinanceContext.tsx`,
  `src/pages/SalaryPage.tsx`.
- **Company model (Avansert employer cost): planned follow-ups.** PR 1 ships fixed pay, levers and
  the one-year result, and the MCP tools are in. Next, each with its own plan picture first:
  (1) commission pay per group, with a flag for what the % covers and full 12 % holiday pay;
  (2) scenario presets on the levers and a key-client loss. **Why deferred**: split into PRs to
  keep each one reviewable. **Unblock**: a plan picture approved for each. **Where**:
  `src/lib/companyCost.ts`, `src/components/CompanyModelPanel.tsx`, `mcp/`.
- **Company model: items left out of scope.** Monthly cash flow (holiday-pay month, bonus payout,
  VAT and tax dates, invoiced vs paid, cash buffer, client debt), key person and new-hire ramp-up,
  subcontractors, owner salary vs dividend, fixed-price project risk. **Why deferred**: they need
  monthly timing or new group types; the model is one year. **Unblock**: a monthly projection in
  `companyCost.ts`. **Where**: `src/lib/companyCost.ts`.
- **Holiday pay after a job change.** `feriepengerSurplus` takes last year's base from whichever
  job was active, so it assumes one employer. After a switch, the old employer pays its holiday pay
  at exit, and the new one pays next year only on what it paid you, while it still deducts the full
  5 weeks in its holiday month. The app shows neither the gap nor that the exit payout should cover
  it. **Why deferred**: found while answering a question with the MCP, and it changes a figure in
  guarded money maths. **Unblock**: a plan picture for how a job change shows on the Salary page,
  then split the base per job in `feriepenger.ts` with tests. **Where**: `feriepengerSurplus` in
  `src/lib/feriepenger.ts`, `holidaySurplus` in `mcp/derive.ts`, `src/pages/SalaryPage.tsx`.
- **Public holidays after 2027.** `norwegianCalendar.ts` has 2026 and 2027; later years fall back
  to the 2027 count. **Unblock**: add each year's weekday holidays with a source. **Where**:
  `src/lib/norwegianCalendar.ts`.
- **2027 withholding tables aren't out yet.** `TREKK_PARAMS` only has 2026. The Trekk tables
  workflow opens a `tier:review` PR once Skatteetaten publishes (usually December). **Unblock**:
  review and merge that PR. **Where**: `.github/workflows/trekk-tables.yml`,
  `scripts/trekk/update-trekk-year.mjs`, `src/lib/forskuddstrekk.ts`.

## Payslip importer

- **More providers.** Visma and Tripletex are supported; another one is a `PayslipParser` pushed onto
  `PROVIDERS`. **Unblock**: a sample PDF. **Where**: `src/lib/payslip/index.ts`.
- **Tripletex leaves fields empty.** No annual salary or position %; holiday pay is derived from YTD
  figures; bonus rows aren't mapped; tabelltrekk and multi-month exports are untested.
  **Unblock**: more samples. **Where**: `src/lib/payslip/parseTripletexPayslip.ts`.
- **Visma line items (on-call / overtime) aren't parsed.** The thousands-space and column separator
  are the same character, so per-column amounts are ambiguous. **Unblock**: parse columns by the
  pdf.js X position (`transform[4]`), then map rows to `OvertimeEntry`/`BonusEntry`. **Where**:
  `src/lib/payslip/parseVismaPayslip.ts`, `src/lib/payslip/extractPdfText.ts`,
  `src/components/PayslipImportModal.tsx`.

## Bank import

- **Heuristics to tune.** The keyword table (`src/lib/categorize.ts`), transfer detection
  (`src/lib/transfers.ts`), transfer-suggestion thresholds
  (`src/lib/transferSuggestions.ts`, tuned on one dataset), envelope name hints (`NAME_HINTS` in
  `src/lib/envelopes.ts`). Pending rows with amount drift (tips, forex) aren't matched to their
  booked twin by design.
- **Managed encryption key is co-located** with the data unless `EB_KEY_SECRET` is set
  out-of-band. **Where**: `server/bank.js`.
- **Bank endpoints are unauthenticated** like the rest of the app on a no-auth deploy. **Where**:
  `server/index.js`.
- **Legacy rows are unlabeled.** Transactions imported before multi-account support have no
  `account`/`bank` and can't be back-attributed. Likewise, rows synced before account numbers
  were captured have no `accountNumber`/`counterpartyAccountNumber`, so own-account transfer
  matching only covers rows the bank returns again (sync window). **Unblock**: a one-off full
  re-fetch within the bank's history limit. **Where**: `server/bank.js` (`fetchMappedTransactions`
  window), `src/lib/transfers.ts`.
- **The amount matcher can still net a loan or card payment.** Own-account matching skips loan
  and card accounts, but the older equal-amount pairing in `findInternalTransferIds` doesn't know
  account types, so an unambiguous checking-to-loan payment with both legs synced is netted as a
  transfer instead of counting as debt service. **Why deferred**: rows carry no account type, only
  the server's account list does. **Unblock**: stamp the account type (or a "debt account" flag)
  on rows at sync and exclude those legs from pairing. **Where**: `src/lib/transfers.ts`,
  `server/bank.js` (`fetchMappedTransactions`, `ownAccountNumber`).
- **An auto-matched transfer can't be un-marked.** `segment: 'transfer'` only adds rows to the
  transfer set; there is no override that takes a row the matcher netted back into spending.
  **Why deferred**: needs a new segment value (or flag) plus UI. **Unblock**: an explicit
  "not a transfer" override honoured by `excludedTransferIds`. **Where**: `src/lib/transferRules.ts`,
  `src/lib/segments.ts`, `src/pages/BudgetPage.tsx`.

## Budget and savings UI

- **Outlays: no partial refund.** An outlay is open or refunded as a whole. When the employer
  refuses part of it, the user sets the row back to «Vanlig» (or splits it by hand into two rows).
  **Why deferred**: v1 of outlays keeps one refunded mark per row. **Unblock**: a refunded amount
  on the mark (`outlayRefund.amount`), with the open remainder in the box and in
  `outlayAdjustedIncomes`. A payslip refund line smaller than the outlay it pays back is not
  matched either; it shows as a line without a match. **Where**: `src/lib/outlays.ts`
  (`matchPayslipRefunds`), `src/components/OutlayBox.tsx`.
- **Only Tripletex payslips close outlays.** A Tripletex import reads the «Ansattutlegg» lines
  and marks the matched outlays refunded; the Visma parser reads no refund lines
  (`reimbursements: null`), so those months keep the hand-marked flow. **Why deferred**: no Visma
  sample with refund lines. **Unblock**: such a sample. **Where**:
  `src/lib/payslip/parseVismaPayslip.ts`.

- **Two small transaction-log issues from the #443 review.** (1) With no days in `dailyData`
  the end-of-period balance shows 0 in the negative colour (`undefined >= 0`), at both footers.
  (2) CSV export revokes the blob URL right after `a.click()`, which some browsers may do before
  the download starts. **Why deferred**: a month always has days, and the download works in the
  browsers tested; neither was reproduced. **Unblock**: a report of either, or the next change
  to the log. **Where**: the footers and `exportCSV` in `src/pages/budget/TransactionLog.tsx`.
- **`BudgetPage.tsx` is still about 1,200 lines.** The transaction log moved to
  `src/pages/budget/TransactionLog.tsx`; the fixed-expenses card (`renderGroup`) and the savings
  card (`renderSavings`) are the next candidates. **Why deferred**: they share the expense and
  saving dialogs, the delete confirm, the read-only past-month state and the envelope figures with
  the page, so a split needs many props and was kept out of the log change. **Unblock**: decide
  whether those cards should read `useFinance()` themselves and own their dialogs. **Where**:
  `renderGroup` and `renderSavings` in `src/pages/BudgetPage.tsx`.
- **`SavingsAllocationPanel` is the one place that writes both `savings` and `fixedExpenses`.**
  Correct, but the likeliest spot for a future regression. **Where**: `createExpenses` in
  `src/components/SavingsAllocationPanel.tsx`.
- **The savings target shrinks as you automate, by construction** (it's a share of the
  uncommitted residual). Surfaced in the panel rather than changed. **Where**:
  `calcRecommendations` in `src/lib/calculations.ts`.
- **Year review counts every saving as spending.** `monthlyCashflow` now reports a plan paydown
  under `saved` like a savings transfer (#369), but `yearReview` folds `saved` back into
  `expenses` on purpose (#363), so its "Spending" column, net and savings rate still treat
  saving, paydown included, as money out. **Why deferred**: showing saving apart there changes
  the Year review's savings rate for every savings transfer, not just the paydown, which reverses
  a deliberate choice. **Unblock**: decide whether the Year review should split spending from
  saving like the cashflow chart. **Where**: `yearReview` in `src/lib/yearReview.ts`,
  `src/pages/YearReviewPage.tsx`, `yearReviewSummary` in `mcp/derive.ts`.
- **A target the options don't list still shows the wrong one.** A plan row whose debt or savings
  account was deleted has no matching option, so the select shows "Bufferkonto". `ExpenseDialog` does
  the same for a mortgage expense in first-buyer mode, and saves the mortgage while showing a debt.
  **Why deferred**: found in review of the first-buyer mortgage fix, and each needs its own
  wording. **Unblock**: add a disabled option for whatever target is missing, as the panel now does
  for a mortgage or a revolving debt. **Where**: `options` in
  `src/components/SavingsAllocationPanel.tsx`, `debtOptions` in `src/components/ExpenseDialog.tsx`.
- **Two order cases left in the plan-paydown interest rule.** (1) Pausing a regular instalment
  after a plan paydown's catch-up was answered, while the instalment's own catch-up was still due,
  still gives a different balance than the other order: at answer time its due months counted as
  paid by it, so interest was charged. The same holds when the instalment's own catch-up is
  declined after or before the plan paydown's is answered. (2) A departed-paydown stamp does not record whether the
  expense that left was a plan paydown, so its months count as charged, and another plan paydown's
  catch-up there gets the interest give-back instead of the interest-free path (a slightly lower
  balance). **Why deferred**: (2) needs a new field on the persisted `PaydownStamp`; both are rare.
  **Unblock**: store a plan-paydown flag on `PaydownStamp`, then treat such stamps as
  `extraPrincipal` in the per-month rule. **Where**: `computeAutomationPostings`, `PaydownStamp` and
  `departedPaydownRules` in `src/lib/automation.ts`, `Assets.departedPaydowns` in
  `src/context/FinanceContext.tsx`.
- **The savings-rate principal still charges interest to a lone plan paydown.** The runner now
  puts a plan paydown wholly on the principal in a month no regular instalment rule pays (a debt
  also needs a `minPayment` above 0; `extraPrincipal` on the rule), but `monthlyPaydownPrincipal` builds its rules from the fixed
  expenses alone, without the allocations, so in that case it still takes the month's interest
  out of the paydown and the savings-rate chart counts less principal than the runner posts.
  **Why deferred**: it changes a number the savings-rate chart shows, and the fix was scoped to the
  runner. **Unblock**: pass the allocations (and debts, housing mode) to
  `monthlyPaydownPrincipal`, give its debt state the `minPayment` (the MCP copy lacks it), and set `extraPrincipal` the way `buildAutomationRules` does.
  **Where**: `monthlyPaydownPrincipal` in `src/lib/automation.ts`, its callers in
  `src/context/FinanceContext.tsx` (`paydownPrincipal`) and `mcp/derive.ts` (`paydownPrincipal`).
- **`targetRateOfIncome` overshoots once the target is fully automated.** It adds the target share
  of the residual left after the transfers on top of the transfers themselves, so with the whole
  target automated the target line reads above what the plan sets aside. **Why deferred**: found
  in review; changing it moves the savings-rate target line and the on-track status in the app
  and the MCP. **Unblock**: compute the target as the plan's target saving (as
  `calcRecommendations` does) over income, plus the paydown principal. **Where**:
  `targetRateOfIncome` in `src/lib/savingsRate.ts`, `SavingsRateChart.tsx`, `BudgetPage.tsx`,
  `savingsRateHealth` in `mcp/derive.ts`.
- **Some one-legged savings transfers are still counted twice in the cashflow.** The cashflow
  and year review match a planned saving to its imported outgoing row only when the payee after
  "Til:" is the saving's name (`savingsMatch.ts`), so a real purchase can never vanish. Accepted
  misses, where the old double count stays: the transfer drifts more than 1 % from the plan; a
  saving is split over several transfers, or several savings go out as one; the transfer lands in
  another month; a 'rest' or percent saving resolved from estimated income differs from what was
  sent; the destination text isn't the saving's name. **Why deferred**: matching on text any
  looser lets bill payments (every nettgiro and avtalegiro has "til:" and an account number)
  claim a saving. **Unblock**: store an account number on each saving and compare it with the
  row's `counterpartyAccountNumber` (captured since #358); that match needs no name or amount
  heuristics. **Where**: `src/lib/savingsMatch.ts`, `src/context/FinanceContext.tsx` (`Saving`),
  `src/lib/transfers.ts` (`normalizeAccountNumber`).
- **Cross-month envelope rollover.** Unused envelope room doesn't carry over. **Where**:
  `src/lib/envelopes.ts`, `src/context/FinanceContext.tsx`.

## Balances, history and provenance

- **No staleness surfacing on user-entered balances.** Derive last-touched from the latest
  `balanceSnapshots` month where the value changed, then an age dimension on `ProvenanceBadge` and a
  monthly reconcile prompt. A "at 7% it would now be ~X, confirm" suggestion belongs here too (growth
  never posts by design). **Where**: `src/lib/provenance.ts`, `src/components/ui/ProvenanceBadge.tsx`,
  `src/lib/snapshots.ts`, `src/components/HistoryManagerModal.tsx`.
- **Provenance is a value-comparison heuristic** (a deliberate value equal to the default shows
  "Default"); a fix needs a `touched` set. Badges could extend to fixed-expense seeds,
  `loan`/`homeowner`/`transition` and `savingsTargetPercent`. **Where**: `src/lib/provenance.ts`.
- **History before debt historization is equity-only**, and history months stored only as a total
  aren't split by co-owner share. Can be hand-corrected in the History manager. **Where**:
  `netWorthSeriesFrom` in `src/lib/netWorth.ts`, `src/lib/ownership.ts`.

## Housing

- **A declined or short catch-up can still make prompt order move a loan by tens of kroner.** Full
  catch-ups now give the same balance in any order. When an earlier prompt was declined (or paid
  less than the interest), the months it left uncharged come before months it did charge, and the
  later prompt charges them on today's balance, which already holds the earlier prompt's later
  payments, instead of on the balance in that month. **Why deferred**: the runner keeps only the
  current balance, so the balance in a past month isn't known. **What would unblock**: a per-loan
  balance by month (or the payment history) the runner can rewind to. **Where**:
  `computeAutomationPostings` in `src/lib/automation.ts`.
- **Loan modelling.** Annuity only (no serial loans), annual-granularity amortization (no bank
  schedule import), no rate-change history. **Where**: `src/lib/calculations.ts`.
- **Residence history isn't linked to the current home**, and Kjøpe & selge doesn't write the move
  into history. **Where**: `src/context/FinanceContext.tsx`, `src/lib/property.ts`,
  `src/pages/BoligPage.tsx`.
- **Sekundærbolig tax model is simplified** (no Airbnb regime, no owner-occupied rental rule, no
  household formuesskatt, no loss benefit, no botid exemption). **Where**: `src/lib/secondHome.ts`.
- **Market data, phases 2 and 3.** Listing search/compare tools, more filters, watch status, price
  history, Entur transit distance; then market stats and a wait-or-switch Forecast scenario.
  **Unblock**: phase 1 accepted. **Where**: `mcp/tools/market.ts`, `server/market.js`,
  `src/pages/bolig/MarketPanel.tsx`.

## Pension

- **Foreign pension / IRA / 401k** buckets for users who worked abroad.

## Holdings import

- **More providers.** Only Nordnet is supported; the picker shows "Annen leverandør" as coming.
  **Unblock**: a sample export from another broker, then a parser that returns a
  `HoldingsImport`. **Where**: `src/lib/holdings/model.ts`,
  `src/components/holdings/HoldingsImportModal.tsx`.

## AI assistant (MCP)

- **Risk tolerance and risk profile.** The user can only state a risk profile in the free-text AI
  context notes. Advice on buffer size, how much cash to hold before a big change (for example going
  self-employed) and when to move a fund portfolio to safer funds depends on it. **Why deferred**:
  it adds persisted state and a new field in the UI. **Unblock**: a plan picture for where the
  profile is set (profile or settings) and which advice reads it, for example the buffer target in
  `savingsAndGoals` and `recommendations`. **Where**: `src/context/FinanceContext.tsx` (every
  persist site), `set_profile` in `mcp/tools/write.ts`, `savingsAndGoals` and `recommendations` in
  `mcp/derive.ts`.
- **Data the MCP does not return.** Found while helping with a holiday-pay and a self-employment
  question. Each gap made the assistant guess or ask:
  (1) without a holdings import, `get_assets_and_debts` gives the portfolio value and gain, but not
  the account type (ASK or plain depot) or the deposits, so the tax-free ASK withdrawal room is a
  guess (with an import, `get_holdings` has them, and `import_holdings` takes the Nordnet CSV
  exports);
  (2) part of the buffer account cannot be marked as set aside for a known cost (for example holiday
  pay saved for next year's holiday deduction), so the buffer looks larger than it is;
  (3) `get_savings_and_goals` gives months covered but not the monthly total-fixed and essential
  amounts behind them;
  (4) a debt with `rate: 0` does not say whether the rate is unknown or an interest-free period, or
  when that period ends, and a credit card paid in full every month looks like debt;
  (5) the write tools do not cover all of what the UI can do. The budget core (savings transfers,
  fixed-expense loan links and match, transaction segments, one-month saving adjustments and the
  savings plan rows) and the Salary page (jobs, salary, bonus, overtime and hours rows, tax card,
  payday, payslips), the Pension page (`update_pension`), the savings plan's two buttons
  (`create_plan_transfers`, `sync_plan_amounts`), the Bolig page (housing mode, current-loan
  fields, sale and bridge-loan costs, capacity overrides), goals (account link, clearing deadline
  and notes), the BSU used mark, the history manager (backfill, correct, delete, clear), the
  settings that change a number (region, flat tax rate, automation switch, language, display
  currency, growth and savings assumptions, employer-cost settings and salary override, forecast
  scenarios), the holdings CSV import (`import_holdings`), residences, second-home scenarios, the
  borrowing-check inputs, transaction templates, the transaction log's bulk actions, removing an
  old account's rows and disconnecting a bank have tools now. Left out on purpose: the password on
  or off, wiping all data, restoring a backup and pure screen state. The goal is parity: every edit
  the UI can make has an MCP tool.
  Reads now also return the salary history for every year, a budget month's can-spend and each
  fixed expense's posting status, the asset projection, forecast scenario B, bands and FIRE, and
  the whole bank sync log. One gap is left there: with `month`, `get_budget_summary`'s plan figures
  (`totalFixedExpenses`, `monthlySavings`) still use today's fixed expenses for a recorded past
  month, while its `canSpend` reads the month's snapshot. It was left so that change did not
  also rework `budgetSummary`; to close it, give `budgetSummary` in `mcp/derive.ts` the
  snapshot-aware view that `budgetMonth` in `mcp/deriveExtra.ts` uses, with a test.
  **Why deferred**: each needs its own small change, and (2) and (4) add persisted state.
  **Unblock**: (3) is a read-only addition to `mcp/derive.ts`; (1) needs a way to enter the
  account type and deposits by hand; (2) and (4) need a plan picture; (5) is a check of each
  other UI edit dialog against `mcp/tools/write.ts`, with tests. **Where**:
  `savingsAndGoals` and `holdingsSummary` in `mcp/derive.ts`, `mcp/tools/read.ts`,
  `mcp/tools/write.ts`, `src/context/FinanceContext.tsx`.
- **Run the monthly work on the server every morning.** `run_monthly_work` (MCP) does the work the
  app does when it is opened (categories, this month's automatic transfers, snapshots), but only
  when an assistant calls it. If nobody opens the app or asks, a month's transfers wait. **Why
  deferred**: the server is plain Node `require` code with no build step, and the work lives in
  TypeScript in `src/lib`; this change kept the MCP side only. **Unblock**: a server build step
  that bundles `src/lib/automationPlan.ts` and what it imports (for example an esbuild bundle in
  the Dockerfile's server stage), then a daily timer beside the bank sync that runs the same steps
  as `mcp/monthlyWork.ts` and saves with source `auto`. Catch-ups (two months or more) still wait
  for the user. **Where**: `server/index.js` (bank-sync timer), `Dockerfile:51`,
  `src/lib/automationPlan.ts`, `mcp/monthlyWork.ts`.

## Tooling and infrastructure

- **`formatMoney` review notes from #442.** (1) The fallback for a currency code Intl rejects
  prints `XX1 2469135.78` with 2 decimals but `XX1 2,469,136` with 0. (2) `decimals: 2` means
  "the currency's default" (JPY shows none), so a name such as `short: boolean` would read
  truer. (3) The tests compare exact Intl strings (no-break space, U+2212), which an ICU change
  in a Node upgrade can break. (4) A new `Intl.NumberFormat` is built for every value; the two
  formatters could be built once per settings change. **Why deferred**: none is a bug a user
  hits today. **Unblock**: (1) changes visible text, so it needs a yes; the rest are free to do.
  **Where**: `formatMoney` in `src/lib/format.ts`, `src/lib/format.test.ts`, `money` in
  `src/context/FinanceContext.tsx`.
- **`typescript` 7 is blocked upstream.** `typescript-eslint` peers `typescript <6.1.0`.
  **Unblock**: a release widening it. **Where**: `package.json`.
- **Dev-only audit alerts with no usable fix.** minimatch GHSA-g3hv-75wg-m249 is fixed only in
  11.x, which removes `makeRe` and RegExp entries in `Minimatch.set`; every parent (eslint,
  typescript-eslint, glob 11 via workbox-build, filelist, app-builder-lib, @electron/asar,
  dir-compare) still pins 3.x to 10.x, so an override would break lint and the build. glob
  GHSA-3g3m-2fjr-6pw4 needs glob 14 and workbox-build pins ^11. deepmerge GHSA-gcqx-w48m-w2h4 has no
  patched release (via @rollup/plugin-node-resolve). All are build or lint tooling, never shipped.
  **Unblock**: parent releases that accept minimatch 11 / glob 14, or a deepmerge fix. **Where**:
  `package-lock.json`, `desktop/package-lock.json`.
- **MCP generic `set_field` / `describe_field`.** Needs the default `assets`/`loan`/`pension`/
  `homeowner`/`transition`/`fixedExpenses` constants moved into `src/lib`, and a type check for the
  ~20 weakly guarded registry keys. **Where**: `src/lib/payloadRegistry.ts`,
  `src/context/FinanceContext.tsx`, `mcp/tools/write.ts`.

## Desktop app

- **Windows signing is wired but off** until the SignPath Foundation application is approved and the
  secrets are set. **Where**: `.github/workflows/desktop-build.yml`, `desktop/README.md`.
- **macOS stays unsigned.** The owner decided not to pay for an Apple Developer account, so the
  Gatekeeper warning stays for DMG and Homebrew installs. Stripping quarantine in the cask was rejected
  because it would silently bypass the check for everyone. **Unblock**: a free way to sign, or the
  owner changing that decision. **Where**: `desktop/electron-builder.yml`,
  `desktop/build/entitlements.mac.plist`.
- **The update notice ignores Homebrew.** A brew install still gets the new-version notice and the
  offer to open the download page, when it should run `brew upgrade --cask headroom-finance`. **Why
  deferred**: noted while documenting the move to brew; the app can't yet tell how it was installed.
  **Unblock**: detect a brew install (for example the Caskroom) or mention the brew command in the
  notice for everyone. **Where**: `desktop/update.js`, `desktop/main.js`.
- **The update check only notifies.** Self-install needs both platforms signed, and macOS stays
  unsigned. **Where**:
  `desktop/update.js`, `desktop/main.js`.
- **Launch from a disk image or with Gatekeeper is still slow.** Running from a freshly mounted DMG
  took about 3 s to a visible window on an M4 Pro, against 0.5 s from a local copy, and nothing tells
  the user to move the app. Not fixed because `app.moveToApplicationsFolder()` has not been tried on an
  ad-hoc signed build, and the quarantine cost has not been measured because the Gatekeeper prompt
  needs a person. **Unblock**: try both on a quarantined download. **Where**: `desktop/main.js`.
- **Bank linking is untested in the desktop app.** The callback lands in the system browser and
  breaks if the port moves off 3737. **Unblock**: a `headroom://` protocol handler. **Where**:
  `desktop/main.js`, `server/bank.js`.
