# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Working approach

These guidelines bias toward caution over speed. For trivial tasks, use judgment.

### Think before coding

Don't assume. Don't hide confusion. Surface tradeoffs.

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### Simplicity first

Minimum code that solves the problem. Nothing speculative.

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### Surgical changes

Touch only what you must. Clean up only your own mess.

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: every changed line should trace directly to the user's request.

### Goal-driven execution

Define success criteria. Loop until verified.

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

### Track unfinished work in BACKLOG.md

If you leave anything unfinished, partially implemented, or explicitly defer it, add an entry to `BACKLOG.md` in the repo root before reporting the task done. Don't bury deferrals in chat — they vanish next session.

Each entry needs four things: **what** the work is, **why** it was deferred, **what would unblock it**, and **where** the relevant code lives (file paths). Read existing entries for the format.

Don't put work-in-progress on `BACKLOG.md` — WIP belongs on a branch. The backlog is for *known gaps the team has agreed to leave for later*. If you finish an item, delete it.

What counts as "unfinished":
- Tier 1 / Tier 2 splits where you only shipped Tier 1.
- Out-of-scope items you noticed but didn't fix.
- Features behind a feature flag that still need ramping or cleanup.
- Tests skipped, mocks left in, debug logging not yet stripped.
- TODO comments you wrote (write the entry instead — TODOs rot in code).

What does NOT belong:
- Forward-looking ideas the user didn't agree to defer ("we could also..."). Either do them or drop them.
- Codebase-wide debts that pre-existed your work and the user didn't ask you to track.

### No AI attribution in commits

Commits and PRs read as the human author's. No AI fingerprint, ever.

- No `Co-Authored-By` trailer naming Claude or any AI.
- No session links or IDs (e.g. a `Claude-Session:` trailer).
- No "Generated with Claude Code", 🤖 emoji, or similar tool signatures in commit messages, PR descriptions, or issue bodies.
- Describe the change, not the tool that produced it.

These guidelines are working if: fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

## Development

**Docker-first.** The app is normally run and tested in Docker, not local Vite:

```bash
just build     # build image + start (rebuilds if running) → http://localhost:8080
just up        # start without rebuilding
just down      # stop
just restart   # restart without rebuilding
just seed      # seed the volume with demo data (idempotent)
just backup    # copy the SQLite DB out to ./backups/
```

> **Service-worker cache gotcha:** the PWA precaches the app shell. After `just build`, a browser with the app open serves the *old* cached version until the "new version" prompt is accepted (or the SW is cleared / hard-reloaded). If a UI change "doesn't show up", it's almost always this — accept the update prompt or clear the SW, don't assume the build failed.

A pure-local path also exists (see README "Local development"): `node server/index.js` + `npm run dev` (Vite proxies `/api` → `:3001`).

Tests: `npm test` (Vitest, run once), `npm run test:watch`, or a single file `npx vitest run src/lib/debt.test.ts`. Browser smoke tests: `npm run test:e2e` (Playwright, `e2e/`, throwaway server and `DATA_DIR`). Lint: `npm run lint`.

## Before reporting a task complete

Run, and make pass:

```bash
npx tsc -b && npx tsc -p mcp/tsconfig.json --noEmit && npm run lint && npm test
```

For changes with runtime UI surface, also `just build` and smoke-test the affected page in the browser (0 console errors). Remember the SW cache gotcha above when verifying UI changes.

## Security baseline

Applies to any project with a network, auth, or data surface — APIs, web apps, services. Skip it for a pure CLI, library, or offline tool, but say so when you skip. This is a floor that heads off the incidents that hit vibe-coded apps most often. It is not a substitute for a real threat model or a security review.

**Two defaults that flip the common failure modes:**
- **Deny by default.** Every endpoint, query, and storage rule starts closed and opens only for a reason you can state. An endpoint with no auth decision is a bug, not a public route.
- **Every input crossing a trust boundary is hostile** until validated — request bodies, query params, headers, path segments, uploaded files, third-party responses, anything a user can influence.

**Authentication and authorization**
- Every endpoint makes an explicit auth decision. "Public" is a choice you write down, not one you forget into.
- Authorize the object, not just the route: confirm the caller may act on *this specific* record. An ID from the client is a request, never proof of ownership — this broken-access-control / IDOR class is the most common serious bug.
- Read identity (user, role, tenant) from the verified session or token on the server. Never accept it as a request parameter.
- Enforce on the server. Hiding a button or a route in the client is not access control.

**Don't hand-roll the dangerous parts**
- Use the framework's auth, sessions, password hashing, and crypto. No custom JWT verification, no homemade login, no roll-your-own crypto.
- Reach the database through parameterized queries or the ORM. Never assemble SQL, shell commands, or HTML by concatenating user input.

**Secrets**
- Never in source, client bundles, logs, or error messages. Server-side only, validated at startup, loaded the way `### Environment variables` describes.
- A secret that ever landed in a commit is compromised — rotate it. Deleting the line does not help; git remembers.

**Abuse and cost**
- Rate-limit and size-cap anything unauthenticated or expensive: login, signup, password reset, search, uploads, and any call to a paid or model API. A runaway bill is a security incident too.

**Input and output**
- Validate and parse at the boundary with a schema, and allowlist the fields you accept — never bind a request body straight onto a database model (mass assignment).
- Don't reflect raw user input into HTML, SQL, shell, file paths, or outbound URLs (XSS, injection, path traversal, SSRF).
- Generic errors to the client, full detail to server logs only. Keep secrets and personal data out of logs.

**Data exposure**
- Storage and row-level rules default to deny (RLS on, buckets private). Return only the fields the caller needs — no password hashes, internal flags, or other users' rows.
- Restrict CORS to known origins; never `*` together with credentials.

**Before shipping anything with a network or data surface, confirm:** authenticated, authorized for the specific object, input validated, secrets out of code, rate limit on public or expensive paths, errors and logs leak nothing.

## Architecture

- **Frontend:** React 19 + TypeScript + Vite, Tailwind CSS v4, Recharts, `vite-plugin-pwa`. SPA with route-level code splitting (`src/App.tsx`).
- **Backend:** Node + Express (`server/index.js`), serving the built SPA and a tiny JSON API.
- **Storage:** SQLite via `better-sqlite3`, a **single row** holding the entire app state as one JSON blob.
- **Deployment:** one Docker image (multi-stage), data in a named volume `headroom_data`. No authentication — single-user, loopback-bound by default (see README "Security").

### Data flow rules

- **All app state is one JSON blob.** `GET /api/data` returns it; `POST /api/data` overwrites it wholesale (last-write-wins, single row keyed `'headroom'`). There is no per-field API.
- The client loads once into `FinanceContext` (`src/context/FinanceContext.tsx`) and auto-saves the whole blob (debounced) on any change. `POST` is only enabled after a successful load, so empty defaults can't clobber real data; demo mode never persists.
- The persist/export payload shape is currently hand-maintained in several places in `FinanceContext.tsx` — when you add a piece of persisted state, update **every** site (autosave payload + its dep array, `applyData`, `importAll`, demo snapshot, and `SettingsPage` export) or it silently drops from backup/restore.
- **The volume holds the user's real financial data.** Never POST test payloads to the running app to exercise write paths — use a throwaway `DATA_DIR` (`DATA_DIR=$(mktemp -d) PORT=3999 node server/index.js`). GET/read-only checks against the live app are fine.

### Safety rules for AI-assisted changes

- This is a money-math app: the highest-risk bug class is `undefined`/`NaN` leaking into arithmetic and rendering in a chart. Guard divisions and array lookups; prefer the shared helpers.
- **Pure calculation logic lives in `src/lib/` and must have unit tests.** Don't inline financial formulas into page components — reuse `calcMonthlyPayment`, `calcNorwegianTax`, `parseLocaleNumber`, `currentMonthKey`, etc. Tax constants are year-keyed in `norwegianTax.ts` (`TAX_PARAMS`, resolved per call by `taxYearNow()` or the year passed in).
- `POST /api/data` shape-validates the payload; keep that guard when touching the endpoint.

### Environment variables

- `DATA_DIR` (server): where SQLite lives (default `../data`, `/data` in Docker). `PORT` (server, default 3001). No `.env` schema — these are the only two.

### Directory layout

```
server/           Express API, SSB inflation fetch, SQLite, seed, docker-entrypoint
src/
├── context/      FinanceContext — single source of app state
├── i18n/         translations table (nb, en)
├── lib/          Pure calc/domain logic + Vitest tests (tax, loan, debt, equity, validators); company/ for the company files
├── pages/        One component per route (Budget, Dashboard, Assets, Loan, Salary, Forecast, …)
├── components/   Shared UI (modals, charts, sections) + ui/ primitives; company/ for the company parts
└── hooks/        Small shared hooks
```

### UI rules

- **Use CSS design tokens, never raw hex.** Colours come from CSS custom properties (`var(--accent)`, `var(--text-2)`, `var(--chart-*)`, etc.) defined in `src/index.css`. Don't hardcode hex values in components.
- **Never branch JSX copy on `lang`.** User-facing strings belong in the translations table in `src/i18n/translations.ts`; `lang` should only select the locale, not appear in component JSX. (There is legacy `lang === 'nb' ? … : …` code being migrated out — don't add more.)
- Respect `prefers-reduced-motion` and `:focus-visible` (handled globally).

### Code quality

- **Reuse before adding** — check shared utilities and components before writing new ones.
- **Prefer established frameworks over reinventing** — reach for a well-maintained, widely-used library or framework before hand-rolling auth, routing, state, validation, dates, HTTP, and the like. The same goes for the UI: build on a proven component library or design system (e.g. shadcn/ui, Radix, MUI, Chakra) instead of hand-rolling buttons, modals, dropdowns, and form controls — you get accessibility, keyboard handling, and a consistent look for free. Mature libraries are battle-tested and keep the app feeling consistent; bespoke versions drift and rot. Only build your own when no good option fits, and say why.
- **Use current, supported versions** — pick libraries that are actively maintained and pull a recent, supported release. Avoid end-of-life or abandoned dependencies; an unmaintained library is a security and upgrade liability.
- **No dead code** — if a button has no handler, implement or remove it.
- **No premature abstractions** — only extract a helper when it's used in 2+ places.

## Maintainer

What an unattended maintainer run (a verksted stage) is told about this repo. It reads only this section, so keep it self-contained.

**Verify:** `npm ci && npm ci --prefix server && npx tsc -b && npx tsc -p mcp/tsconfig.json --noEmit && npm run lint && npm test`. Must pass before any PR is opened; CI runs the same and is what gates a merge.

**Audit:** `npm outdated`, `npm audit --omit=dev`, `npm outdated --prefix server`.

**Tiers.** Every issue carries exactly one:

- `tier:auto` (may merge without me once CI is green and the gate approves): dependency bumps dependabot does not cover (`server/`, `mcp/`, `desktop/`), lint or type fixes with no behaviour change, added tests, docs, CI and workflow tidying, dead code that `tsc` proves unused.
- `tier:review` (opens a PR and waits for me): anything that changes a number a user sees, the shape of persisted data, a UI, an API response, or a default. When in doubt, `tier:review`.

**Guarded.** Never `tier:auto`. Don't refactor or "improve" these on your own, but a bug is not a reason to leave them alone: when a calculation here is wrong, fix it as `tier:review`, with a test that fails before the fix and passes after it, and the reasoning or source (Skatteetaten, NAV, regjeringen.no) in the PR body:

- The money maths in `src/lib/`: `norwegianTax.ts`, `folketrygd.ts`, `afp.ts`, `feriepenger.ts`, `employerCost.ts`, `pension.ts`, `pensionAccrual.ts`, `restskatt.ts`, `bsu.ts`, `salary.ts`.
- `src/context/FinanceContext.tsx` where state is persisted, applied or imported (payload shape).
- `server/index.js` (`POST /api/data` validation) and `server/auth.js`.

**MCP tools:** every MCP tool is an area tool, declared as data in an area file in `mcp/areas/` (a view, action, record kind or delete kind), never a raw `server.tool` or `server.registerTool` call. For the design rules, the checklist for each kind of change and the golden-file rules, follow `.claude/skills/headroom-mcp-tools/SKILL.md`.

**Never:** run the app or the server against the real data volume (use `DATA_DIR=$(mktemp -d)`); edit `CHANGELOG.md`, any `version` field, or the release-please PR; touch PRs from `dependabot[bot]` or branches named `release-please--*`.

**Conventions:** conventional commit prefixes (`fix:`, `chore:`, `docs:`, `test:`, `ci:`) so release-please sorts them; the no-AI-attribution rule above applies to issues and PR bodies too.
