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

38 tools; 36 are listed until the user turns on housing market data. Each area (a
page of the app) has one read tool (`get_<area>`, with a `view` field) and one write
tool (`edit_<area>`, with an `action` field). Every delete goes to `delete_record`,
so one permission rule covers all deletes. In a write tool, `create` and `update`
take one nested object named after the record kind (`create` takes no `id`,
`update` needs one); any other action takes its own nested object, or none. A
write tool with one action takes its fields at the top. Each tool's description
lists its views, actions and fields; the server instructions list the tools by
area.

Read tools never write. Each write does a rev-checked read-modify-write, returns
the new `rev` and what changed, and `undo` action `undo` with that `rev` reverts
it (the notes below name the few that undo cannot reverse).

The table is made from the area files in `mcp/areas/` (see [Tests](#tests)).

<!-- BEGIN tools: made by npx tsx mcp/areas/readme.ts, do not edit -->
| Area | Tool | Kind | Covers | Views or actions | Delete kinds |
| --- | --- | --- | --- | --- | --- |
| Oversikt | `get_overview` | read | net worth at a glance, open questions, recommendations | `overview` (default), `questions`, `recommendations` |  |
| Månedlig arbeid | `monthly_work` | write | run the month, answer its questions, savings plan buttons | `run` (`run`); `answer_catch_up` (`catch_up`); `resolve_gain_review` (`gain_review`); `create_plan_transfers`; `sync_plan_amounts` |  |
| Budsjett | `get_budget` | read | a month's plan, can-spend, cash flow, spending | `summary`, `spending` |  |
| Budsjett | `edit_budget` | write | fixed expenses, category budgets, a month's income, suggestions | `create`, `update` of `fixed_expense`; `set_category_budget` (`category_budget`); `set_month_income` (`month_income`); `dismiss_suggestion` (`suggestion`) | `fixed_expense` |
| Transaksjoner | `query_transactions` | read | search transactions, templates, rules | `transactions` (default), `templates`, `rules` |  |
| Transaksjoner | `edit_transactions` | write | transactions, categories, refunds, rules, templates | `create`, `update` of `transaction`, `transaction_template`; `set_category` (`categorize`); `recategorize`; `mark_refunded` (`refund`); `add_rule` (`rule`) | `transaction`, `rule`, `transaction_template` |
| Sparing | `get_savings` | read | emergency fund, goal progress | one view |  |
| Sparing | `edit_savings` | write | goals, transfers, savings plan, accounts, buffer earmarks | `create`, `update` of `goal`, `savings_transfer`, `savings_allocation`, `savings_account`; `set_month_override` (`month_override`); `set_buffer_earmarks` (`buffer_earmarks`) | `goal`, `savings_transfer`, `savings_allocation`, `savings_account` |
| Gjeld | `get_debts` | read | debts, payoff plan | one view |  |
| Gjeld | `edit_debts` | write | debts other than the mortgage | `create`, `update` of `debt` | `debt` |
| Lønn | `get_income` | read | salary, tax, history, payslips, billed hours | `summary`, `history`, `payslips`, `billing` |  |
| Lønn | `edit_income` | write | jobs, salary, bonus, commission, overtime, hours, billed hours, payslips, tax card, payday | `create`, `update` of `job`, `salary`, `bonus`, `overtime`, `hours_snapshot`, `billed_hours`; `set_payslip` (`payslip`); `set_tax_card` (`tax_card`); `set_payday` (`payday`) | `job`, `salary`, `bonus`, `overtime`, `hours_snapshot`, `billed_hours`, `payslip` |
| Bolig | `get_housing` | read | mortgage, borrowing capacity, residences | `mortgage`, `home` (default), `residences` |  |
| Bolig | `edit_mortgage` | write | mortgage, loan checks, mode, sale, co-owners, BSU mark | `update_mortgage` (`current_mortgage`); `update_loan_check` (`loan_check`); `update_borrowing_check` (`borrowing_check`); `set_capacity_overrides` (`capacity_overrides`); `set_mode` (`housing_mode`); `update_transition` (`transition`); `set_co_owners` (`co_owners`); `set_bsu_used` (`bsu_used`) |  |
| Bolig | `edit_residences` | write | residences, completed move, second-home scenarios | `create`, `update` of `residence`, `second_home_scenario`; `complete_move` (`move`) | `residence`, `second_home_scenario` |
| Formue | `get_assets` | read | balances with ids, history, projection, holdings | `summary`, `projection`, `holdings` |  |
| Formue | `edit_assets` | write | today's balances, portfolio account, balance check, past months | `update_balances` (`balances`); `set_portfolio_account` (`portfolio_account`); `confirm_balances` (`balance_check`); `set_history_month` (`history_month`); `fill_history` (`history_fill`) | `history_month`, `all_history` |
| Pensjon | `get_pension` | read | pension estimate | one view |  |
| Pensjon | `edit_pension` | write, one action | pension settings | none: its fields sit at the top |  |
| Prognose | `get_forecast` | read | net-worth forecast | one view |  |
| Selskaper | `get_companies` | read | structure, dividends, plans | `structure`, `dividends`, `plans` |  |
| Selskaper | `edit_companies` | write | companies, owners, ownership, plans | `create`, `update` of `owned_company`, `company_owner`, `company_plan`; `set_ownership` (`company_ownership`) | `owned_company`, `company_owner`, `company_ownership`, `company_plan` |
| Selskapsmodell | `get_company_model` | read | company model, employer cost | `model` (default), `cash`, `employer_cost` |  |
| Selskapsmodell | `edit_company_model` | write | model settings, employer cost, quick setup, calibration | `update_model_settings` (`model_settings`); `update_employer_cost` (`employer_cost`); `quick_setup` (`quick_setup`); `calibrate` (`calibrate`) |  |
| Selskapsmodell | `edit_company_model_rows` | write | groups, cost lines, a new hire | `create`, `update` of `company_group`, `company_cost_line`; `set_new_hire` (`company_hire`) | `company_group`, `company_cost_line` |
| Beregn | `simulate` | read | what-if for mortgage, debt and company; saves nothing | `what_if`, `company` |  |
| Innstillinger | `get_settings` | read | settings | one view |  |
| Innstillinger | `edit_settings` | write | settings, assumptions, forecast scenarios, profile, AI notes, reminders | `update_settings` (`settings`); `update_assumptions` (`assumptions`); `update_forecast_scenarios` (`forecast_scenarios`); `set_profile` (`profile`); `set_ai_context` (`ai_context`); `show_tips_again`; `set_reminder` (`reminder`) |  |
| Bank | `get_bank` | read | banks, accounts, sync log | one view |  |
| Bank | `bank` | write | sync now, account numbers on older rows, daily sync, account names | `sync`; `fill_older_rows`; `set_auto_sync` (`auto_sync`); `rename_account` (`bank_account`) | `bank_account_data` |
| Bank | `disconnect_bank` | write, one action | forget a bank connection | none: its fields sit at the top |  |
| Import | `import_data` | write | Nordnet and Skatteetaten files | `holdings` (`holdings`); `skatteetaten` (`skatteetaten`) |  |
| Historikk | `get_history` | read | revisions, a past revision, year review, history gaps | `revisions`, `revision`, `year_review`, `history_gaps` |  |
| Historikk | `undo` | write | undo a change, restore a revision | `undo` (`revision`); `restore` (`revision`) |  |
| Rådata | `get_raw_data` | read | all stored data, the escape hatch | one view |  |
| Markedsdata (if its tools are shown) | `get_home_valuation` | read, off by default | home value | one view |  |
| Markedsdata (if its tools are shown) | `import_market_data` | write, off by default | homes for sale, sold homes | `listings` (`listings`); `sales` (`sales`) |  |
| Every area | `delete_record` | write | delete one record of any kind | `kind`, with the keys below | all |

`delete_record` kinds (`?` = optional key):

| Kind | Keys | What it deletes |
| --- | --- | --- |
| `fixed_expense` | `id` | a recurring budget line; a loan link's stamp stays in assets.departedPaydowns. |
| `transaction` | `id?`, `ids?`, `confirm?` | one transaction by id, or many by ids (at most 1000; every id must exist, or nothing changes; more than 20 need confirm: true after the user agreed). A bank-imported row is remembered as deleted, so a sync does not bring it back. |
| `rule` | `type`, `id` | a category, label, transfer or outlay rule: type and id (from query_transactions view rules). |
| `transaction_template` | `id` | a saved template of the add-transaction dialog. |
| `goal` | `id` | a savings goal. |
| `savings_transfer` | `id` | a savings transfer; balances it already moved stay. |
| `savings_allocation` | `id` | a savings-plan row; transfers already made from it stay. |
| `savings_account` | `id` | a savings account. |
| `debt` | `id` | a debt that is not the mortgage. |
| `job` | `id` | a job with its salary, bonus, overtime, hours and billed-hours rows (OTP already posted for them stays); an OTP scheme linked to it falls back to every job's pay. To record that you left a job, use edit_income update with its endDate instead. |
| `salary` | `id` | a salary entry. |
| `bonus` | `id` | a bonus; OTP already posted for it stays, and the same row typed in again takes over what was posted for it. |
| `overtime` | `id` | an overtime row; OTP as for a bonus. |
| `hours_snapshot` | `id` | an hours row. |
| `billed_hours` | `id` | a billed-hours row. |
| `payslip` | `month` | one month's stored payslip; the month's income override stays (edit_budget action set_month_income with clear: true removes it). |
| `residence` | `id` | a home in the residence history. |
| `second_home_scenario` | `id` | a second-home scenario. |
| `history_month` | `month` | one past month entered by hand (source "manual"); a month the app recorded is corrected with edit_assets action set_history_month instead. |
| `all_history` | `confirm` | every recorded month (balances and net-worth figures, auto and by hand) except this month; only when the user asks to start the history over. |
| `owned_company` | `id`, `planId?` | a company and every ownership line to and from it. |
| `company_owner` | `id`, `planId?` | an other owner and the shares they hold. |
| `company_ownership` | `owner`, `company`, `planId?` | the ownership line `owner` → `company`. |
| `company_plan` | `id` | a plan; today's structure does not change. |
| `company_group` | `id` | a role group; if it was your group, your group moves to the first delivery group. |
| `company_cost_line` | `id` | a cost line of the company model. |
| `bank_account_data` | `key`, `confirm` | Settings › bank, «Slett kontoens data»: every transaction of an account no longer in a bank connection (key = the rows' account; get_bank lists the connected ones, which are refused), and the account's name. Bank rows are remembered as deleted, so a sync does not bring them back. Needs confirm: true after the user agreed. |
<!-- END tools -->

Every edit the app offers has a tool, except these, which are left out on purpose:

- What needs a secret or the user's consent in a browser: the bank key, the bank
  application ID and redirect URL, a new bank link (BankID), and the password on or off.
- Server setup and what deletes everything: housing market data on or off (off
  wipes it), wiping all data and restoring a backup.
- What belongs to one browser: push notifications on a device and their quiet hours.
- Pure screen state: hidden menu items, hiding one tip, chart switches, demo mode, the guide.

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
  (0-1) and is clamped, as in the panel. `homeUse` and the fields after it say how the user uses the
  home and decide its tax; a scenario without them is a home that is only let.
- `edit_residences` action `complete_move` finishes a move as the Bolig page's
  «Fullfør flyttingen» does: the sold home gets its end date and sale price, the
  new home becomes the current one, and the home value, mortgage, co-owners and
  housing mode follow it. Stored months stay. It runs only in the
  `transitioning` mode, so a repeated call changes nothing.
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
- `edit_assets` action `fill_history` is the history manager's "Fill in" dialog:
  it stores estimated debts for past months recorded without them, and what must
  come out of months with only a total (debt, a co-owner's part). `get_history`
  view `history_gaps` lists the months, the proposal and the questions the user
  must answer first. Recorded figures stay, and one call is one revision.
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
  ones (`openOutlays`). `amount` refunds a part of one outlay and the rest stays
  open (`refunded` and `remaining` on the row); `settle: true` says the employer
  pays no more, and the rest becomes ordinary spending in the month of the
  purchase. A refund counts in its `month` (default: the month of the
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
  `overtime` or `hours_snapshot` checks it when given, and a `bonus` of type `commission` and `billed_hours` require it. On the `update` of a `bonus`, `overtime` or `hours_snapshot`
  `jobId: null` makes a row unassigned, and a job id assigns it.
- `edit_income` `create` of a `job` mirrors the job dialog: a new current job ends every earlier current
  job the month before it starts (`endPreviousJobs: false` keeps them), and
  `initialSalary` also records a salary entry. `delete_record` kind `job` also deletes the
  job's salary, bonus, overtime, hours and billed-hours rows and moves an OTP scheme linked to
  it to every job's pay, as the app does.
- `edit_income` action `set_payslip` stores one month's payslip figures and sets that month's income
  override to the net pay, as the payslip import does. `delete_record` kind `payslip` leaves
  the income override. Optional `reimbursements` (the slip's expense refund
  lines) are stored on the payslip, so the budget takes exactly their total out
  of the month's income, and are matched to open outlays paid on or before the
  month's payday (the nominal day the app shows, no weekend shift; the month's
  end without a payday): same amount first, else the smallest set that adds
  up. The matched outlays are marked refunded (source `payslip`). A line that
  may be a part refund is never matched on its own: `suggested` names the outlay
  when only one fits, and `mark_refunded` with `amount`, `ref` and `month` records it. A refund marked by
  hand that month without `ref` that has a line's amount is that line and gets its
  `ref`; when more than one could be it, or the outlay has that amount
  under another `ref` or month, the line stays in `unmatched`. Omitted, the
  lines already stored for the month stay and nothing is matched again; `[]`
  says the slip has none and `null` removes them. When lines are replaced or
  removed, the month's earlier payslip matches are opened first. The result
  is `{ ok, rev, changedFields, refunds, reopened, undo }`: `refunds` is
  `{ matched, unmatched, suggested? }` (null when no lines were given) and `reopened` the
  ids of earlier matches open again. It no longer has the before/after
  `changed` list that other write tools return.
- `edit_income` action `set_tax_card` takes a table number Skatteetaten publishes or a percent; the
  year defaults to this year. `edit_budget` `fixed_expense` (create and update)
  refuses an amount of 0, as the expense dialog does. Its `rollover` switch
  ("Overfør ubrukt") needs a category or match: room left in the envelope at
  month end then adds to next month (from recorded months only; overspending
  does not carry). `get_budget` view `summary` shows it as the envelope's `carried`.
- `edit_pension` takes the Pension page's ranges (rates in percent, IPS up to
  the yearly cap). A change to which pay the OTP counts (bonuses, overtime,
  on-call, the job link, last year's pay as the base) applies from the next
  unposted month, so the auto-post record is rebased, as on the page. Last year's
  pay (`otpUsesLastYearPay`) moves bonuses and overtime to the year after, so a
  switch in the middle of a year can count one in two years or in none. Switching
  an auto-post on stamps this month: the first contribution posts next month and
  the months it was off are not caught up. It is refused when the page disables
  the switch (no salary or OTP rate, no IPS contribution). `foreignPensions` replaces the whole list of pension from
  abroad (accounts and lifelong pensions, amounts in kroner); a row left out is deleted and named in `warning`. The birth year is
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
   question. While one waits on a loan, nothing posts to that loan: its other
   payments wait too and post with the answer. A portfolio posting leaves the gain-review question;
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
one-month posting has not run yet. Several questions on one loan (`answerTogether`) are answered in
one call, with `answers: [{ ruleId, choice }]` or `all: true`: they post in one calculation, together
with the loan's other due payments (`alsoPosts`). A part of them is refused and the missing ones are
named. Until the answer, every write that changes a payment on the loan (amount, pause, loan, plan row, a
delete) or the loan's balance, rate or terms is refused with the question named (`assertWaitingLoansKept`,
called for every write in `mcp/tools/write.ts`); `undo` works as always. `monthlyWorkReason` also names a loan that waits for an answer, when nothing else is due.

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

## Old tool names

Before the area tools, the server had 140 tools, one for each read, add, update
and delete. They are gone, with no aliases. If you have prompts, notes or
permission rules with the old names, this table gives the call that does the
same now. It also lists area tools that a later release merged into another
tool.

<!-- BEGIN old-tools: made by npx tsx mcp/areas/readme.ts, do not edit -->
| Old tool | Now |
| --- | --- |
| `add_bonus` | `edit_income` action `create` (`bonus`) |
| `add_fixed_expense` | `edit_budget` action `create` (`fixed_expense`) |
| `add_goal` | `edit_savings` action `create` (`goal`) |
| `add_hours_snapshot` | `edit_income` action `create` (`hours_snapshot`) |
| `add_job` | `edit_income` action `create` (`job`) |
| `add_overtime` | `edit_income` action `create` (`overtime`) |
| `add_residence` | `edit_residences` action `create` (`residence`) |
| `add_rule` | `edit_transactions` action `add_rule` (`rule`) |
| `add_salary` | `edit_income` action `create` (`salary`) |
| `add_savings_allocation` | `edit_savings` action `create` (`savings_allocation`) |
| `add_savings_transfer` | `edit_savings` action `create` (`savings_transfer`) |
| `add_second_home_scenario` | `edit_residences` action `create` (`second_home_scenario`) |
| `add_transaction` | `edit_transactions` action `create` (`transaction`) |
| `add_transaction_template` | `edit_transactions` action `create` (`transaction_template`) |
| `answer_catch_up` | `monthly_work` action `answer_catch_up` (`catch_up`) |
| `calibrate_company_from_accounts` | `edit_company_model` action `calibrate` (`calibrate`) |
| `clear_history` | `delete_record` kind `all_history` (`confirm`) |
| `create_plan_transfers` | `monthly_work` action `create_plan_transfers` |
| `delete_bonus` | `delete_record` kind `bonus` (`id`) |
| `delete_company_cost_line` | `delete_record` kind `company_cost_line` (`id`) |
| `delete_company_group` | `delete_record` kind `company_group` (`id`) |
| `delete_company_owner` | `delete_record` kind `company_owner` (`id`, `planId`) |
| `delete_company_plan` | `delete_record` kind `company_plan` (`id`) |
| `delete_debt` | `delete_record` kind `debt` (`id`) |
| `delete_fixed_expense` | `delete_record` kind `fixed_expense` (`id`) |
| `delete_goal` | `delete_record` kind `goal` (`id`) |
| `delete_history_month` | `delete_record` kind `history_month` (`month`) |
| `delete_hours_snapshot` | `delete_record` kind `hours_snapshot` (`id`) |
| `delete_job` | `delete_record` kind `job` (`id`) |
| `delete_overtime` | `delete_record` kind `overtime` (`id`) |
| `delete_owned_company` | `delete_record` kind `owned_company` (`id`, `planId`) |
| `delete_payslip` | `delete_record` kind `payslip` (`month`) |
| `delete_residence` | `delete_record` kind `residence` (`id`) |
| `delete_rule` | `delete_record` kind `rule` (`type`, `id`) |
| `delete_salary` | `delete_record` kind `salary` (`id`) |
| `delete_savings_account` | `delete_record` kind `savings_account` (`id`) |
| `delete_savings_allocation` | `delete_record` kind `savings_allocation` (`id`) |
| `delete_savings_transfer` | `delete_record` kind `savings_transfer` (`id`) |
| `delete_second_home_scenario` | `delete_record` kind `second_home_scenario` (`id`) |
| `delete_transaction` | `delete_record` kind `transaction` (`id`) |
| `delete_transaction_template` | `delete_record` kind `transaction_template` (`id`) |
| `delete_transactions` | `delete_record` kind `transaction` (`ids`) |
| `disconnect_bank` | `disconnect_bank` |
| `edit_payslips` | `edit_income` action `set_payslip` or `set_tax_card` or `set_payday` |
| `get_asset_projection` | `get_assets` view `projection` |
| `get_assets_and_debts` | `get_assets` view `summary` |
| `get_bank_status` | `get_bank` |
| `get_budget_summary` | `get_budget` view `summary` |
| `get_company_dividends` | `get_companies` view `dividends` |
| `get_company_model` | `get_company_model` view `model` |
| `get_company_plans` | `get_companies` view `plans` |
| `get_debt_analysis` | `get_debts` |
| `get_employer_cost` | `get_company_model` view `employer_cost` |
| `get_forecast` | `get_forecast` |
| `get_history_revision` | `get_history` view `revision` |
| `get_holdings` | `get_assets` view `holdings` |
| `get_home_valuation` | `get_home_valuation` |
| `get_housing` | `get_housing` view `home` |
| `get_mortgage` | `get_housing` view `mortgage` |
| `get_overview` | `get_overview` view `overview` |
| `get_owned_companies` | `get_companies` view `structure` |
| `get_pending_questions` | `get_overview` view `questions` |
| `get_pension` | `get_pension` |
| `get_raw_data` | `get_raw_data` |
| `get_recommendations` | `get_overview` view `recommendations` |
| `get_residences_and_scenarios` | `get_housing` view `residences` |
| `get_salary_and_tax` | `get_income` view `summary` |
| `get_salary_history` | `get_income` view `history` |
| `get_savings_and_goals` | `get_savings` |
| `get_settings` | `get_settings` |
| `get_spending_analysis` | `get_budget` view `spending` |
| `get_year_review` | `get_history` view `year_review` |
| `import_holdings` | `import_data` action `holdings` (`holdings`) |
| `import_listings` | `import_market_data` action `listings` (`listings`) |
| `import_sales` | `import_market_data` action `sales` (`sales`) |
| `import_skatteetaten` | `import_data` action `skatteetaten` (`skatteetaten`) |
| `list_history` | `get_history` view `revisions` |
| `list_payslips` | `get_income` view `payslips` |
| `list_transaction_templates` | `query_transactions` view `templates` |
| `mark_outlays_refunded` | `edit_transactions` action `mark_refunded` (`refund`) |
| `query_transactions` | `query_transactions` view `transactions` |
| `remove_account_data` | `delete_record` kind `bank_account_data` (`key`, `confirm`) |
| `remove_company_ownership` | `delete_record` kind `company_ownership` (`owner`, `company`, `planId`) |
| `rename_bank_account` | `bank` action `rename_account` (`bank_account`) |
| `resolve_gain_review` | `monthly_work` action `resolve_gain_review` (`gain_review`) |
| `restore_revision` | `undo` action `restore` (`revision`) |
| `run_monthly_work` | `monthly_work` action `run` (`run`) |
| `set_ai_context` | `edit_settings` action `set_ai_context` (`ai_context`) |
| `set_bank_auto_sync` | `bank` action `set_auto_sync` (`auto_sync`) |
| `set_bsu_used` | `edit_mortgage` action `set_bsu_used` (`bsu_used`) |
| `set_buffer_earmarks` | `edit_savings` action `set_buffer_earmarks` (`buffer_earmarks`) |
| `set_capacity_overrides` | `edit_mortgage` action `set_capacity_overrides` (`capacity_overrides`) |
| `set_category_budget` | `edit_budget` action `set_category_budget` (`category_budget`) |
| `set_co_owners` | `edit_mortgage` action `set_co_owners` (`co_owners`) |
| `set_company_ownership` | `edit_companies` action `set_ownership` (`company_ownership`) |
| `set_history_month` | `edit_assets` action `set_history_month` (`history_month`) |
| `set_housing_mode` | `edit_mortgage` action `set_mode` (`housing_mode`) |
| `set_monthly_income` | `edit_budget` action `set_month_income` (`month_income`) |
| `set_payday` | `edit_income` action `set_payday` (`payday`) |
| `set_payslip` | `edit_income` action `set_payslip` (`payslip`) |
| `set_profile` | `edit_settings` action `set_profile` (`profile`) |
| `set_savings_month_override` | `edit_savings` action `set_month_override` (`month_override`) |
| `set_tax_card` | `edit_income` action `set_tax_card` (`tax_card`) |
| `set_transactions_category` | `edit_transactions` action `set_category` (`categorize`) |
| `setup_company_quick` | `edit_company_model` action `quick_setup` (`quick_setup`) |
| `simulate_company` | `simulate` view `company` |
| `sync_bank` | `bank` action `sync` |
| `sync_plan_amounts` | `monthly_work` action `sync_plan_amounts` |
| `undo_change` | `undo` action `undo` (`revision`) |
| `update_asset` | `edit_assets` action `update_balances` (`balances`) |
| `update_assumptions` | `edit_settings` action `update_assumptions` (`assumptions`) |
| `update_bonus` | `edit_income` action `update` (`bonus`) |
| `update_borrowing_check` | `edit_mortgage` action `update_borrowing_check` (`borrowing_check`) |
| `update_company_settings` | `edit_company_model` action `update_model_settings` (`model_settings`) |
| `update_current_mortgage` | `edit_mortgage` action `update_mortgage` (`current_mortgage`) |
| `update_employer_cost` | `edit_company_model` action `update_employer_cost` (`employer_cost`) |
| `update_fixed_expense` | `edit_budget` action `update` (`fixed_expense`) |
| `update_forecast_scenarios` | `edit_settings` action `update_forecast_scenarios` (`forecast_scenarios`) |
| `update_goal` | `edit_savings` action `update` (`goal`) |
| `update_hours_snapshot` | `edit_income` action `update` (`hours_snapshot`) |
| `update_job` | `edit_income` action `update` (`job`) |
| `update_loan` | `edit_mortgage` action `update_loan_check` (`loan_check`) |
| `update_overtime` | `edit_income` action `update` (`overtime`) |
| `update_pension` | `edit_pension` |
| `update_residence` | `edit_residences` action `update` (`residence`) |
| `update_salary` | `edit_income` action `update` (`salary`) |
| `update_savings_allocation` | `edit_savings` action `update` (`savings_allocation`) |
| `update_savings_transfer` | `edit_savings` action `update` (`savings_transfer`) |
| `update_second_home_scenario` | `edit_residences` action `update` (`second_home_scenario`) |
| `update_settings` | `edit_settings` action `update_settings` (`settings`) |
| `update_transaction` | `edit_transactions` action `update` (`transaction`) |
| `update_transaction_template` | `edit_transactions` action `update` (`transaction_template`) |
| `update_transition` | `edit_mortgage` action `update_transition` (`transition`) |
| `upsert_company_cost_line` | `edit_company_model_rows` action `create` or `update` (`company_cost_line`) |
| `upsert_company_group` | `edit_company_model_rows` action `create` or `update` (`company_group`) |
| `upsert_company_owner` | `edit_companies` action `create` or `update` (`company_owner`) |
| `upsert_company_plan` | `edit_companies` action `create` or `update` (`company_plan`) |
| `upsert_debt` | `edit_debts` action `create` or `update` (`debt`) |
| `upsert_owned_company` | `edit_companies` action `create` or `update` (`owned_company`) |
| `upsert_savings_account` | `edit_savings` action `create` or `update` (`savings_account`) |
| `what_if` | `simulate` view `what_if` |
<!-- END old-tools -->

## Tests

`npx vitest run mcp/tools.test.ts` — pure-derivation tests plus a live round-trip
against a **throwaway** server (`DATA_DIR=$(mktemp -d)`), never your real data.

The tool tables above are made from the area files and `mcp/areas/mapping.json`.
After a change to an area file, `npx tsx mcp/areas/readme.ts` writes them again;
`mcp/areas/readme.test.ts` fails while they are out of date. How to add or change a
tool: `.claude/skills/headroom-mcp-tools/SKILL.md`.
