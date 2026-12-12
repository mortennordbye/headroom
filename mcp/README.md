# Headroom MCP server

A local [Model Context Protocol](https://modelcontextprotocol.io) server that lets
an AI (Claude Desktop, Claude Code, …) read your Headroom financial data, compute
insights, and make guarded changes. It runs on your machine over **stdio** and
talks to the running app's local HTTP API — no network exposure, no new ports.

## How it works

- **Reads and writes go through the app's `/api/data`**, never SQLite directly, so
  every write inherits the server-side guards (payload validation, optimistic-
  concurrency `rev`, bank-transaction reconcile, user-field preserve).
- **Insight math is the app's own tested `src/lib` code** — the tools reproduce the
  exact derivations the UI uses (`mcp/derive.ts`), so the numbers match the app.
- Runs via `tsx` (no build step): `npm run mcp`.

## Configuration (env)

| Var | Default | Meaning |
| --- | --- | --- |
| `HEADROOM_URL` | `http://localhost:8080` | Origin of the running app. Use `:3001` for the local `node server/index.js` path. |
| `HEADROOM_PASSWORD` | _(unset)_ | Only needed if the app has auth enabled; the server logs in once and reuses the session cookie. |

## Wiring it into a client

### Claude Code (`.mcp.json` in the repo root, or `claude mcp add`)

```json
{
  "mcpServers": {
    "headroom": {
      "command": "npx",
      "args": ["tsx", "mcp/server.ts"],
      "env": { "HEADROOM_URL": "http://localhost:8080" }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

Use absolute paths (Desktop does not run from the repo):

```json
{
  "mcpServers": {
    "headroom": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/headroom/mcp/server.ts"],
      "env": { "HEADROOM_URL": "http://localhost:8080" }
    }
  }
}
```

Start the app first (`make up`), then start/restart the client.

## HTTP transport (for remote / web clients)

`npm run mcp` speaks **stdio** — perfect for a local desktop client, but a web
connector (e.g. a claude.ai remote MCP) needs HTTP. `npm run mcp:http` serves the
exact same tools (shared `createServer()`) over the MCP **Streamable HTTP**
transport, stateless, at `POST /mcp`.

It is network-reachable, so it is locked down by default:

| Var | Default | Meaning |
| --- | --- | --- |
| `HEADROOM_MCP_TOKEN` | _(required)_ | Bearer token every request must send (`Authorization: Bearer …`). The server **refuses to start** without it. |
| `HEADROOM_MCP_HOST` | `127.0.0.1` | Bind address. Keep it loopback; only widen behind a TLS-terminating reverse proxy / VPN you control. |
| `HEADROOM_MCP_PORT` | `3900` | Listen port. |

Plus `HEADROOM_URL` / `HEADROOM_PASSWORD` as above (it still reads/writes through
the app's `/api/data`).

```bash
HEADROOM_MCP_TOKEN=$(openssl rand -hex 32) npm run mcp:http
```

Baked-in guards: constant-time token check, DNS-rebinding protection, a 1 MB body
cap, and a fixed-window rate limit (120 req/min per IP). There is **no TLS here** —
the token is the only credential, so terminate TLS in front of it if you expose it
beyond loopback. On a shared/remote deploy, gate it behind the app's own auth
(`AUTH_PLAN.md`) too.

## Tools

**Read (safe, read-only):**

| Tool | What it returns |
| --- | --- |
| `get_overview` | View `overview`: net worth, gross income, equity breakdown, debt-to-income, mortgage status, `monthlyWorkDue`. View `questions`: the questions the app would ask now: catch-ups (transfers or paydowns two months or more behind) and the portfolio gain review, with `monthlyWorkDue`. View `recommendations`: budget plan, savings-rate status, buffer target from the risk profile, buffer before a planned job change, glide path to safer funds for portfolio goals, history-based insights |
| `get_budget` | View `summary`: net income vs fixed/variable, per-type fixed totals, the month's savings transfers (and any one-month adjustment), 12-month cashflow, savings-rate status, the Budget page's can-spend (`canSpend`: can spend, spent so far, left to spend, days left and left per day), each fixed expense's posting status (manual, paused, not started, posted, uncovered, due; from today's settings) and envelope (with the room a rollover envelope `carried` in), `monthlyWorkDue` (`month` optional). View `spending`: spend by category (own-account transfers netted out), month-over-month, budget-vs-actual, top insight, untracked recurring, `monthlyWorkDue` |
| `query_transactions` | View `transactions` (default): filter by date, category, text, amount, kind; totals and per-category sums over all matches. View `templates`: the add-transaction dialog's saved templates. View `rules`: the category, label, transfer and outlay rules, each with its `type` (the keys `delete_record` kind `rule` takes) |
| `get_savings` | Emergency-fund adequacy (two measures, band set by the risk profile), buffer recommendation, per-goal progress with the goal's account link, manual amount and notes |
| `get_debts` | Avalanche/snowball payoff, baseline vs extra payment (months + interest saved) |
| `get_income` | View `summary`: active jobs, gross, full tax breakdown with deductions, marginal rate, derived vs effective net monthly, payslip, restskatt estimate, Skatteetaten's forecast and import date, every job (past ones included), salary/bonus/overtime history, actual-hours rows, tax card and payday (`month` optional). View `history`: the Salary page's history for every year: base, on-call, bonus, overtime and total; change against the year before with CPI next to it; hours a week and effective hourly. With `year`: that year's months, salary rows, bonuses, overtime and hours rows. View `payslips`: every stored payslip, newest month first, with its expense refund lines (`reimbursements`, when stored) and the month's income override |
| `get_housing` | View `home`: borrowing capacity (with manual overrides and the stored `overrides`), planned purchase, second-home scenarios and portfolio (the default). View `mortgage`: active mortgage: payment, remaining term (years + months), payoff month and timeline, LTV, paydown vs plan, yearly amortization, and the user's ownership and loan share with co-owners; `currentLoan` (account name, original amount, balance date, start month, fee) and, when transitioning, `sale` (sale and bridge-loan settings, agent cost, net proceeds, your part, bridge cost). View `residences`: every residence (newest first, `current` marks the current home), every second-home scenario with all its inputs, and the borrowing check (`stored` inputs and the figures `inUse`) |
| `get_assets` | View `summary`: every balance with its id, equity breakdown, BSU room, wealth-tax estimate, recent snapshots, `history` (every recorded month: the recorded net worth and the snapshot's source and balances), imported holdings (as of the last import). View `projection`: the Assets page's growth projection per year: stocks, crypto, cash, home equity, debt, wealth tax and total with its bear/bull band (`years` optional, default 15). View `holdings`: the imported broker holdings: every account (type, target, positions, totals, the ASK net deposits the provider sent), transaction flows per account (deposits, withdrawals, net deposits, dividends), the holdings card's flow tiles, the import history and the figures the last import wrote |
| `get_pension` | OTP/IPS/PKB balances (with imported PKB positions), projection to retirement, retirement income (folketrygd, AFP, OTP, IPS) gross and net, replacement rate |
| `get_forecast` | Year-by-year net-worth projection from the saved forecast assumptions (inflation: the saved one, else the latest CPI change); any lever can be overridden for a what-if. Also the bear/bull `bands`, compare scenario B (`scenarioB`, its unset levers following A) and the FIRE figures (`fire`) |
| `get_companies` | View `structure`: the companies the user owns (Formue → Selskaper): each company's facts and figures, its owners and the user's direct share; other owners; the summary counted in net worth and the wealth-tax base. View `dividends`: the planned dividends paid in a year through the companies: each step with its tax rule (same tax group, the 3 % rule, personal dividend tax), the user's net, what stays in each company and the tax put off by a holding. View `plans`: planned company structures: each plan's companies and its figures beside today's (companies, the user's share, wealth-tax base, yearly costs, planned dividends and their tax); plans change nothing in net worth |
| `get_company_model` | View `model` (default): the company model behind the employer-cost page's Avansert mode (groups, cost lines, hours, bonus, levers) and its results: your own and real cost, your overhead share, break-even rate and utilization, overhead per billable hour, revenue, people cost, bonus, EBIT, margin, estimated tax, KPIs, and the change against the levers at 0. `forYou` has what the company keeps on you (kr and % of what you invoice), the fair salary at the target margin and the salary ceiling (keep = 0; null = no solution), your and the company's salary share of revenue (lønnsandel), what +100 000 kr gross costs and the bonus-pool drop, and the target margin (default: the company margin before bonus, 0 when that is 0 or below; `targetClampedToZero` says so). `quick` is the page's quick setup (answers, guess flags, `edited` after a hand edit of groups or costs), or null; `model.self` is your own billable share and rate where they differ from your group. `ranges` (null without a quick setup) has low, mid and high of keep, keep %, fair salary, ceiling and the company margin before bonus, from the setup's `uncertain` and `dontKnow` answers, and `drivers` ("what matters most"): the guesses sorted by how much they move the fair salary. `model.accounts` is the company's newest public annual accounts from Brønnøysund once fetched (year, SELSKAP or KONSERN, revenue, operating result, net finance, result before tax, årsresultat and equity when filed, employees as persons, and `fittedAt`/`fitMoves` after a fit). `accountsMatch` (`match`, `mismatch`, `unknown`) compares the model with them (more than 10 % of revenue apart is a mismatch), and `basis` is `accounts` when the model was fitted and still matches, else `guesses`. `money` is where the revenue goes: the revenue as one line, every krone by recipient (employees, the state, suppliers, depreciation and interest, kept, owners), the dividend per owner, the guess guide (every input with a typical band, a verdict and what a small step does to the operating result) and your pay today and at `model.salaryTarget` against what the client pays for you. View `employer_cost`: employer cost, break-even/target/billed hourly rate, margin, fair salary |
| `simulate` | Saves nothing. `simulate` view `what_if`: `prepay_vs_invest` or `extra_debt_payment` scenarios. View `company`: lever values, group and cost-line patches (add, change or remove by id) and the money settings (`resale`, `depreciation`, `financeNet`, `payoutPct`) on the stored company model; returns current, simulated and delta, and `ranges` for the current and the simulated model |
| `get_settings` | The settings that change a number, with the app's defaults: region and flat tax rate, the automation switch, language, display currency (USD rate, custom currency), the growth and savings assumptions, the employer-cost page's cost and billing settings and salary override, and the Forecast page's scenarios |
| `get_bank` | Connected banks (`id`) and accounts (key, name), last sync, consent days left, re-link needed, the whole sync log the server keeps (`syncLog`, up to 20; `includeItems` adds the rows each sync added), and `autoSyncDaily` |
| `get_history` | View `revisions`: recent saved revisions (newest first) with timestamps and sizes. View `revision` (`rev`): the full dataset as it was at a past revision. View `year_review`: annual review for a calendar year: income, tax paid, savings rate, top categories, net-worth change, the year's tax settlement from the last Skatteetaten import (`year` optional) |
| `get_raw_data` | The full app-state blob (escape hatch) |

**Write (guarded; each does a rev-checked read-modify-write and returns a before/after diff):**

| Area | Tools |
| --- | --- |
| Budget | `edit_budget`: `create` / `update` of `fixed_expense`; `edit_budget` action `set_category_budget` (`category_budget`); `edit_budget` action `set_month_income` (`month_income`: `month`, `amount` or `clear`) |
| Savings | `edit_savings`: `create` / `update` of `goal`, `savings_transfer`, `savings_allocation` (the savings plan's rows), `savings_account`; `edit_savings` action `set_month_override` (`month_override`); `edit_savings` action `set_buffer_earmarks` (`buffer_earmarks`) |
| Monthly work | `monthly_work` action `run` (`run.dryRun`; the object may be left out); `monthly_work` action `answer_catch_up` (`catch_up`: `ruleId` or `all`, `choice`: `all` / `one`); `monthly_work` action `resolve_gain_review` (`gain_review`: `unrealizedGain` and `portfolio`, or `skip`); `monthly_work` action `create_plan_transfers` and `monthly_work` action `sync_plan_amounts` (the savings plan's two buttons; no object) |
| Transactions | `edit_transactions`: `create` / `update` of `transaction`, `transaction_template` (the add-transaction dialog's templates), and actions `set_category` (`categorize`: `ids`, `category` or null), `mark_refunded` (`refund`: `ids`, `month`, `clear`); `edit_transactions` action `add_rule` (`rule`: `type` `category` / `label` / `transfer` / `outlay`) |
| Debts | `edit_debts`: `create` / `update` of `debt` |
| Balances | `edit_assets` action `update_balances` (`balances`: today's portfolio, gain, BSU, home value, mortgage balance, crypto, buffer); `edit_assets` action `set_history_month` (`history_month`: backfill or correct a past month) |
| Housing | `edit_mortgage` actions `update_mortgage` (`current_mortgage`), `update_loan_check` (`loan_check`: the planned purchase loan), `set_mode` (`housing_mode`); `edit_mortgage` action `update_borrowing_check` (`borrowing_check`: the second-home panel's check); `edit_mortgage` action `set_capacity_overrides` (`capacity_overrides`); `edit_mortgage` action `update_transition` (`transition`: sale and bridge-loan costs, share of the next home); `edit_mortgage` action `set_co_owners` (`co_owners`); `edit_mortgage` action `set_bsu_used` (`bsu_used`) |
| Salary | `edit_income`: `create` / `update` of `job` (update `endDate` ends a job), `salary`, `bonus`, `overtime`, `hours_snapshot` |
| Payslips | `edit_payslips` action `set_payslip` (`payslip`); `edit_payslips` action `set_tax_card` (`tax_card`); `edit_payslips` action `set_payday` (`payday`) (a month's income override: `edit_budget` action `set_month_income`) |
| Pension | `edit_pension` (its fields sit at the top: balances, rates, IPS contribution, OTP base, auto-post switches, folketrygd, AFP, payout years, birth year, retirement age, `restoreAssumptionDefaults`) |
| Company model | `edit_company_model_rows` (`create` / `update` of `company_group`, `company_cost_line`), `edit_company_model` (actions `update_model_settings`, `quick_setup`, `calibrate`, and `edit_company_model` action `update_employer_cost`) |
| Settings | `edit_settings` action `update_settings` (`settings`: region, flat tax rate, automation switch, language, display currency); `edit_settings` action `update_assumptions` (`assumptions`: growth rates, savings target, `restoreDefaults`); `edit_settings` action `update_forecast_scenarios` (`forecast_scenarios`: scenario a and b, compare); `edit_settings` action `set_ai_context` (`ai_context`); `edit_settings` action `set_profile` (`profile`); `edit_company_model` action `update_employer_cost` (cost and billing settings, solve-for, salary override, `restoreDefaults`) |
| Bank | `bank` action `sync` (as «Synkroniser nå»; the server stores the new rows, then they get categories; no object; `rev` is a new revision only when `bankRowsStored` is true, and `undo` in the result names the revs to undo); `bank` action `set_auto_sync` (`auto_sync`: `enabled`); `bank` action `rename_account` (`bank_account`: `key`, `name`; empty name clears it); `disconnect_bank` (`id`, `confirm: true`; a server action, not undoable); `delete_record` kind `bank_account_data` (`key`, `confirm: true`; an old account's rows and name) |
| Companies | `edit_companies`: `create` / `update` of `owned_company` (`ownedByMePct` for the user's own share; null clears a figure), `company_owner`, `company_plan` (a copy of today's structure; `planId` on the other objects changes a plan), and action `set_ownership` (refused for a loop or an ENK, with the reason) |
| Deletes | `delete_record` (keys per record kind: `fixed_expense`, `transaction` (`id`, or `ids` with `confirm: true` for more than 20), `rule` (`type` and `id`), `transaction_template`, `goal`, `savings_transfer`, `savings_allocation`, `savings_account`, `debt`, `job`, `salary`, `bonus`, `overtime`, `hours_snapshot`, `payslip` (`month`), `residence`, `second_home_scenario`, `history_month` (`month`), `all_history` (`confirm: true`), `owned_company`, `company_owner`, `company_ownership`, `company_plan`, `company_group`, `company_cost_line`, `bank_account_data` (`key`, `confirm: true`); `planId` for the three company kinds that take it) |
| Holdings | `import_data` action `holdings` (`holdings`: Nordnet CSV exports as text, as the Assets page's CSV import: holdings and transactions files, `targets` per account, `dryRun` for the review; max 20 files and 2 MB) |
| Skatteetaten | `import_data` action `skatteetaten` (`skatteetaten`: the bookmarklet's file as text, as the Salary page's «Importer fra Skatteetaten»: payslips per month, tax card, settlements and forecast; budget income untouched; `dryRun` for the review; max 2 MB) |
| Residences | `edit_residences`: `create` / `update` of `residence`, `second_home_scenario` |
| Undo | `undo` action `undo` (`revision`: `rev`, reverts one write); `undo` action `restore` (`revision`: `rev`, the whole dataset back to that revision) |

Notes on a few of them:

- `disconnect_bank` is «Koble fra»: the server forgets the connection and the
  stored transactions stay. It is not a change to the finance data, so it is not
  in the revision history and `undo` action `undo` cannot revert it; a new link needs
  BankID in the app. `delete_record` kind `bank_account_data` is «Slett kontoens data»: only for an
  account that is not in a current connection; its rows and name go, and its
  bank rows are remembered as deleted (undoable). Both need `confirm: true`.
- `edit_residences` `create` of a `second_home_scenario` starts from the panel's defaults, named «Scenario n»,
  with the rate set to the policy rate + 2 points (when known) and the
  appreciation to the house growth assumption. The equity share is a fraction
  (0-1) and is clamped, as in the panel.
- `edit_transactions` action `set_category` and `delete_record` kind `transaction` with `ids` are the transaction
  log's bulk actions: every id must exist, or nothing changes. The category
  marks the rows as a manual choice; bank rows deleted are remembered as deleted,
  and the reply gives the sizes of the deleted-row lists, not the lists.
- `delete_record` kind `transaction` on a bank-imported row (`eb-` id) also adds the id to
  `deletedBankIds` and its date, amount, account and description to
  `deletedBankTombstones`, as the app does, so neither the server's bank reconcile
  nor the first sync after a re-link brings the row back.
- `edit_assets` action `update_balances`: each given field is set alone (a new
  `portfolio` leaves `unrealizedGain` as it is). `houseDebt` is the one stored mortgage balance and stamps its
  month on the `homeowner` slice; `houseValue` is mirrored into the `transition`
  slice, as the app does.
- `edit_mortgage` action `update_mortgage` edits the mortgage the user has (rate, fee, start
  month, balance, remaining term as `termYears` + `termMonths`, original loan
  amount, account name, balance date). The term counts down from the month it
  was set; `balance` is written to `assets.houseDebt` and dated this month, and
  `balanceAsOf` sets that date (it wins in the same call).
  `edit_mortgage` action `update_loan_check` is the planned purchase loan in first-buyer / buy-and-sell modes.
- Writes that change what posts this month wait for the monthly work, as the app
  posts before a page can be touched: the mortgage balance (`edit_assets` action
  `update_balances` `houseDebt`, `edit_mortgage` action `update_mortgage` `balance`,
  `balanceAsOf`, `rente`), a new mode (`edit_mortgage` action `set_mode`) and a
  new BSU mark (`edit_mortgage` action `set_bsu_used`) are refused while an automatic posting is
  due this month, or any catch-up question waits (these fields change the net
  income that sizes the waiting postings). The refusal says to call
  `monthly_work` action `run` (and `monthly_work` action `answer_catch_up`) first.
- `edit_mortgage` action `set_mode` mirrors the mode control: an owner mode dates the mortgage
  balance to this month when it has no date; nothing else changes. In
  first_buyer no mortgage paydown posts; a linked expense keeps its link and its
  months come back as a catch-up when an owner mode returns, as in the app.
- `edit_mortgage` action `set_bsu_used` with `used: true` sets the BSU to 0 and closes it (no tax
  deduction, transfers or new goals to it); `used: false` removes only the mark.
- Goals: `source: "savingsAccount"` needs `savingsAccountId`. As in the goal
  dialog, a goal that leaves `manual` drops `manualCurrent` (a manual goal stores
  0 when none is given), one that leaves `savingsAccount` drops the link, and
  `deadline` / `notes` set to null (or `""`) are removed. A used BSU stays only on
  a goal that already tracks it.
- `edit_assets` action `set_history_month` is the history manager's month editor: the month starts
  from its own record, else the nearest recorded month, else today's balances,
  and is stored as entered by hand (`source: "manual"`) with the co-owners in
  force then. Only months before this month. `delete_record` kind `history_month`
  removes only a month entered by hand; `delete_record` kind `all_history` (with
  `confirm: true`) keeps only this month. The
  net-worth figure the app recorded for a month is left as the app leaves it.
- `edit_mortgage` action `set_co_owners` replaces the whole co-owner list of the current home (the shares
  must validate together). Home value and loan stay the full amounts; the user's
  share is what the co-owners leave. Stored snapshots are rewritten from each
  row's `since`/`until`, as the app does.
- `edit_budget` action `set_month_income` removes a month's override with `clear: true`; `amount: 0`
  is stored as a real zero-income month.
- Every `create` takes no `id` (the server makes it) and every `update` needs one and
  changes only the provided fields. On a debt (`edit_debts`), `rateUnknown`
  marks the rate as a placeholder and `interestFreeUntil` (any debt type, `null`
  removes it) is the first month interest is charged; `rate` is then the rate
  after the period.
- `edit_savings` action `set_buffer_earmarks` replaces the list of parts of the buffer set aside for
  known costs; the emergency-fund figures count only the free part.
- `edit_transactions` action `add_rule` replaces an existing rule of the same type with the same match text.
  An `outlay` rule marks new bank rows at sync, and the stored unmarked expense rows
  dated after the last payday (as the app does). A row the user set back from
  outlay (`outlayOptOut`) is never marked again.
- Outlays: `segment: "outlay"` on an expense is money paid for the employer, open
  until `edit_transactions` action `mark_refunded`; on income it is the refund of one. Both leave
  spending, cashflow and the savings rate. `get_budget` view `spending` lists the open
  ones (`openOutlays`). A refund counts in its `month` (default: the month of the
  last payday): when that month's income is an imported payslip's net (the stored
  income equals the payslip net), the refunded total, less refunds that came as
  their own deposit that month, is taken out of it, because the payslip includes
  the refund.
- A fixed expense linked to a loan (`destinationKind` `mortgage` or `debt`) and a
  savings transfer stamp the current month when the link or destination is new,
  or when they resume from a pause, as the app's dialogs do: the first move is
  next month, so no month is posted twice. An expense that leaves a loan keeps its
  stamp in `assets.departedPaydowns`.
- `edit_savings` action `set_month_override` takes only the current or a later month. For the
  current month it also corrects the balances of transfers that already posted.
- `edit_income` `create` of a `salary` requires an existing `jobId`; a `bonus`,
  `overtime` or `hours_snapshot` checks it when given. On their `update`
  `jobId: null` makes a row unassigned, and a job id assigns it.
- `edit_income` `create` of a `job` mirrors the job dialog: a new current job ends every earlier current
  job the month before it starts (`endPreviousJobs: false` keeps them), and
  `initialSalary` also records a salary entry. `delete_record` kind `job` also deletes the
  job's salary, bonus, overtime and hours rows and moves an OTP scheme linked to
  it to every job's pay, as the app does.
- `edit_payslips` action `set_payslip` stores one month's payslip figures and sets that month's income
  override to the net pay, as the payslip import does. `delete_record` kind `payslip` leaves
  the income override. Optional `reimbursements` (the slip's expense refund
  lines) are stored on the payslip, so the budget takes exactly their total out
  of the month's income, and are matched to open outlays paid on or before the
  month's payday (the nominal day the app shows, no weekend shift; the month's
  end without a payday): same amount first, else the smallest set that adds
  up. The matched outlays are marked refunded (source `payslip`). Omitted, the
  lines already stored for the month stay and nothing is matched again; `[]`
  says the slip has none and `null` removes them. When lines are replaced or
  removed, the month's earlier payslip matches are opened first. The result
  is `{ ok, rev, changedFields, refunds, reopened, undo }`: `refunds` is
  `{ matched, unmatched }` (null when no lines were given) and `reopened` the
  ids of earlier matches open again. It no longer has the before/after
  `changed` list that other write tools return.
- `edit_payslips` action `set_tax_card` takes a table number Skatteetaten publishes or a percent; the
  year defaults to this year. `edit_budget` `fixed_expense` (create and update)
  refuses an amount of 0, as the expense dialog does. Its `rollover` switch
  ("Overfør ubrukt") needs a category or match: room left in the envelope at
  month end then adds to next month (from recorded months only; overspending
  does not carry). `get_budget` view `summary` shows it as the envelope's `carried`.
- `edit_pension` takes the Pension page's ranges (rates in percent, IPS up to
  the yearly cap). A change to which pay the OTP counts applies from the next
  unposted month, so the auto-post record is rebased, as on the page. Switching
  an auto-post on stamps this month: the first contribution posts next month and
  the months it was off are not caught up. It is refused when the page disables
  the switch (no salary or OTP rate, no IPS contribution). The birth year is
  refused when the profile has a birth date (use `edit_settings` action `set_profile`); the stored year
  is accepted as a no-op. In one call the rates apply before the OTP base
  rebase. The auto-post switches, the OTP base and the OTP rates (and
  `restoreAssumptionDefaults`) are refused while an automatic posting is due this
  month or a pension catch-up question waits: run `monthly_work` action `run` (and
  `monthly_work` action `answer_catch_up`) first. Balances, ages and folketrygd are always allowed. `get_pension`
  returns the stored settings, the auto-post state and the folketrygd estimate.
- The settings tools take the pages' own ranges. In `edit_settings` action `update_settings`,
  `customTaxRatePct` is refused unless the region is `generic` (it can be set in
  the same call); `customCurrency` sets the code and rate and switches the display
  to it, as the card's OK button does. Turning `automationEnabled` on posts nothing
  by itself: `monthly_work` action `run` then posts the rules due one month and asks a
  catch-up for the rest, as the app does. `edit_company_model` action `update_employer_cost` with a new
  `solveFor` first stores the value that was solved for (Enkel only), as the
  page does; a value given in the same call wins. In `edit_settings` action `update_forecast_scenarios`
  null sets a lever back to the page's seed. Settings that change what posts this
  month (`region`, `customTaxRatePct`, `automationEnabled`, `savingsTargetPercent`,
  `feriepengesatsPct`) are refused while an automatic posting is due this month
  or any catch-up question waits: call `monthly_work` action `run` (and
  `monthly_work` action `answer_catch_up`) first. A value given but unchanged is no change.
- The company-model tools store `companyModel` sanitized as a whole (the default
  model when none was stored). Your group stays a delivery group: if it becomes
  support or is deleted, it moves to the first delivery group. Levers are clamped
  to the slider range. `edit_company_model` action `update_model_settings` with `applyLevers: true` is
  "Lagre som utgangspunkt": the levers go into the groups and are set to 0.
  `targetMarginPct` (0-60, or null for the company margin before bonus) sets the
  target margin for the fair salary.
  `resale` (cost and mark-up of subcontractors billed on to clients), `depreciation`,
  `financeNet` and `payoutPct` are the company-level money settings; `owners` and
  `salaryTarget` feed the owners view and "Your pay next to what you bring in".
  null removes any of them. A resale or depreciation change drops a fit to the
  accounts, as an hours change does.
- `edit_company_model` action `quick_setup` is the page's quick setup ("Hurtigoppsett"): the same
  answers as the form, all optional (a missing one keeps the stored answer, or
  the industry default on a first setup), plus `uncertain` and `dontKnow` lists.
  It rebuilds the groups, cost lines and your own share, and sets the levers to 0.
  When `quick.edited` is true (groups or costs changed by hand), it refuses unless
  `confirmReplace: true`. One undoable revision; the page then shows "Endret fra
  chat" until the next change to the company model.
- `edit_company_model` action `calibrate` is the accounts card's "Gjør modellen lik
  regnskapet": it marks salary and the typical billable share as `uncertain` (a
  `dontKnow` stays) and moves only these two guesses: the typical
  billable share to meet the accounts' revenue less `resaleSharePct`, then the
  consultants' mean salary to meet the operating result. Without `orgnr` it uses
  the stored accounts; with `orgnr` it fetches them through the app's
  `/api/brreg/:orgnr` (never Brønnøysund directly) and stores them with the fit.
  It stores `accounts.fittedAt` and `fitMoves`; a later change of the answers or
  groups drops them. It refuses, saving nothing, when there is no quick setup,
  the model was edited by hand, the accounts are not in NOK, or there is no
  solution inside the bounds. The result is an estimate, not a proof. One
  undoable revision.
- Ranges: each guess goes to its low and high value one at a time ("usikker":
  salary ±10 %, average rate ±5 %, billable shares ±5 pp, realization ±3 pp,
  office ±20 %; "vet ikke": twice that), and the swings are combined by
  root-sum-square, down and up apart. No guesses give zero width.

**Housing market (opt-in, off by default):**

Listed only while the user has turned on housing market (Bolig page → Marked tab). The stdio
server re-checks the setting every minute and the HTTP server on each request,
so a connected client sees the tools appear or disappear without a restart. The
app enforces the same switch: while it is off, `/api/market/*` answers 404.

| Tool | What it does |
| --- | --- |
| `import_market_data` action `listings` | Store homes for sale (up to 500 per call), keyed by URL. Re-importing records the asking price for `seenOn`, which builds a price history; returns price changes since the previous snapshot |
| `import_market_data` action `sales` | Store sold homes (up to 500 per call); an identical sale is skipped |
| `get_home_valuation` | Value of the current home from imported sales of a similar size nearby (low/mid/high), falling back to the SSB kommune average |

The same rows can also be added in the app without an AI client: one sold home
at a time on the Bolig page's Marked tab, or a JSON file (same fields)
through "Import file" on the same tab.

Headroom never fetches market data. The rows hold facts only (price, fellesgjeld,
size, rooms, floor, year, location, link); unknown fields such as photos or ad
text are rejected. The data lives in its own tables, outside the finance blob, so
it is not part of the revision history or export. "Delete all market data" on
the tab empties it.

`get_overview` includes a `notes` field — the user's free-text plans/goals context
(editable in Settings → "Context for the AI assistant"); `edit_settings` action `set_ai_context` writes it.

### Monthly work

Some work only runs while the app is open in a browser: it gives new bank rows a
category, posts the month's automatic transfers and loan paydowns, asks about
months that were missed, and saves the month's net-worth and balance snapshots.
`monthly_work` action `run` does the same work on the stored data, with the same
`src/lib` functions FinanceContext calls (`src/lib/automationPlan.ts`), in the
app's order:

1. drop departed paydown stamps no catch-up needs (`pruneDepartedPaydowns`);
2. categorize bank rows across all history (`autoCategorizeRows`): rows without a category,
   auto «other» rows, stale auto labels and any row a category rule matches. Rows labelled by
   hand never change;
3. post every rule due for exactly one month, as the app does silently on open.
   A rule due for two months or more posts nothing and comes back as a catch-up
   question. A portfolio posting leaves the gain-review question;
4. remove a buffer builder that reached its target;
5. save this month's (Oslo time) `netWorthHistory` and `balanceSnapshots` entries.

The server also runs this work by itself every morning (from 05:00 in the
server's local time, Oslo in the Docker image, or when it starts later in the
day; `MONTHLY_WORK_DAILY=0` turns it off) and saves it as an `auto` revision when it
changed something, so a month's transfers post even when nobody opens the app or
asks. Catch-up questions still wait for the user.

Nothing posts while `automationEnabled` is false. A pension auto-post that was
switched on but never stamped waits for the app: the app stamps it with the month
it next opens (`stampLoadedPension`), and it posts from the month after. It is one rev-checked write, so
`undo` action `undo` reverts all of it, and a second run in the same month changes
nothing. `dryRun: true` returns the same summary and writes nothing.

Read tools never write. `get_overview` view `overview`, `get_overview` view `questions`,
`get_budget` view `summary` and `get_budget` view `spending` return `monthlyWorkDue: true`
with a `monthlyWorkReason` when the run would change something (rows to
categorize, a posting due, a snapshot to save); their descriptions say that figures
can lag until `monthly_work` action `run` does it, when the user asks. `questionsWaiting: true` means a
catch-up or the gain review waits: `get_overview` view `questions` lists them. The
snapshots are built from the state the app holds after loading the data, so an
app open after a run does not rewrite them. If the flags cannot be computed, the
read still answers without them.
`monthly_work` action `answer_catch_up` mirrors the app's prompt: `all` posts every due month, `one`
posts one month and skips the rest; it asks for `monthly_work` action `run` first when a
one-month posting has not run yet.

Write tools are annotated `destructiveHint`/`idempotentHint` so clients can prompt
for confirmation. They change exactly one blob slice (the mirroring cases
above aside) and leave everything else byte-identical.

## Revision history / undo

Every write is snapshotted server-side into a `finance_history` table in the data
volume, separate from the data blob, so it can't be clobbered by a save and never
leaks into exports. It is a fine-grained undo net on top of the coarse nightly
`.sqlite` backups.

- **Who and what.** Each revision records its `source` (`ui`, `mcp`, `import`,
  `bank-sync`, `auto`, `restore`, `undo`), a `label`, the top-level keys it changed, and the
  revision it was saved on top of (its "before"). MCP writes send
  `X-Headroom-Source: mcp` and label the revision with the fields they touched. The
  app tags an import or a reset as `import`. Clients can only claim `ui`, `mcp` or
  `import`.
- **Retention.** 90 days, never fewer than the newest 20, and at most 200 MB of
  snapshots in total. Back-to-back UI autosaves fold into one revision (gaps under
  10 minutes, sessions up to 30), so an editing session can't push other changes
  out. MCP writes and imports are never folded. A bank sync that brought nothing
  new writes nothing.
- **Undo one change.** `undo` action `undo` (`revision.rev`) reverts only what that revision changed
  and keeps everything saved after it. It is a three-way merge: each touched value
  goes back only if it still equals what the revision wrote. Arrays of `{ id }`
  rows and plain objects merge per row and per field, so undoing one transaction
  edit survives a later bank sync. Sets of ids (like `deletedBankIds`) merge per
  element. If something was changed again since, it refuses with the conflicting
  fields and writes nothing. `get_history` view `revisions` marks each revision `undoable` while
  the revision before it is still kept.
- **Restore everything.** `undo` action `restore` (`revision.rev`) rolls the whole dataset back,
  discarding later saves. Revisions recorded before change tracking can only be
  restored.

Undos and restores are themselves revisions, so both can be undone. The same
endpoints (`/api/history`, `/api/history/:rev`, `/api/history/:rev/restore`,
`/api/history/:rev/undo`) back the Restore points card in Settings. The two POST
routes require an `X-Headroom-Source` header, so a cross-site form can't trigger
them when auth is off.

## Tests

`npx vitest run mcp/tools.test.ts` — pure-derivation tests plus a live round-trip
against a **throwaway** server (`DATA_DIR=$(mktemp -d)`), never your real data.
