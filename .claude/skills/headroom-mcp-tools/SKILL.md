---
name: headroom-mcp-tools
description: How to add or change a tool of the Headroom MCP server (mcp/) - a new or changed view, action, record kind, delete kind or field, a tool description, a result, or the mcp/README.md tool tables. Use it before any change under mcp/areas/, mcp/derive.ts or mcp/mutations.ts that a tool exposes. It has the 14 design rules, a checklist for each kind of change, how to verify, and the safety rules.
---

# Headroom MCP tools

Every MCP tool is an **area tool**. An area file `mcp/areas/<area>.ts` lists its tools,
views, actions, record kinds and delete kinds as data. `mcp/areas/build.ts` makes the
MCP tools from them: the schemas, the checks, the descriptions, `delete_record` and the
server instructions. Never register a tool by hand (`server.tool`, `server.registerTool`):
`areas.test.ts` fails on a registered tool that is not in an area file.

A new feature usually changes one area file, plus its builder in `mcp/mutations.ts` or its
read in `mcp/derive.ts`.

## Where things are

| File | What it holds |
| --- | --- |
| `mcp/areas/types.ts` | The format: `Area`, `ReadTool`, `WriteTool`, `SingleWriteTool`, `View`, `RecordKind`, `Action`, `DeleteKind`; the typed constructors `view()`, `recordKind()`, `action()`, `singleTool()`, `deleteKind()`; the shared delete keys `recordId`, `recordMonth`, `confirmKey`; `fieldsOf()` |
| `mcp/areas/build.ts` | Schemas (`readSchema`, `writeSchema`, `merged`, `deleteSchema`), handlers, `describeTool`, `serverInstructions` |
| `mcp/areas/index.ts` | `AREAS` (the order of the server instructions), `RULES` (the instructions' rules for every tool), `MOVED_THROUGH_STEP` |
| `mcp/areas/mapping.json` | Every tool with the old tools (before the area tools) it replaced. Its tool names must equal the registered tools |
| `mcp/areas/areas.test.ts` | The design rules as tests (schema walk, sizes, hints, registry, examples, superRefine, guards, tool-name scan) |
| `mcp/areas/readme.ts`, `readme.test.ts` | The `mcp/README.md` tool tables, made from `AREAS` and `mapping.json`, and the test that they are current |
| `mcp/derive.ts`, `mcp/deriveExtra.ts` | Reads: the app's own derivations over the blob |
| `mcp/mutations.ts`, `mcp/mutations.test.ts` | Writes: pure builders that change one slice and return `FieldChange[]`; the data-safety tests |
| `mcp/tools/write.ts` | `run()` and `runReport()` (the rev-checked write), `settled` (the settings guard) |
| `mcp/monthlyWork.ts` | `assertPostingsSettled` (the posting guard) and the monthly work |
| `mcp/golden/` | `cases.ts` (calls and the start data), `recorded/<id>.json` (what each call returned and saved) |
| `mcp/eval/` | Tasks for a real model (`tasks.ts`), the free oracle (`oracle.ts`), the paid run (`run.ts`) |

## The design rules

1. **Areas.** Each area has `get_<area>` (field `view`) and `edit_<area>` (field `action`).
   Reads and writes never share a tool. Task tools stay where there is a real task:
   `monthly_work`, `simulate`, `import_data`, `undo`. A write tool with one action is
   `kind: 'single'` (`singleTool()`, today `edit_pension` and `disconnect_bank`): no
   `action` field, its fields sit at the top, and it has `build` or `call`, not both
   (build.ts throws).
2. **Create and update keep their own schemas.** A record kind has a `create` shape (no
   `id`) and an `update` shape (`id` required, every other field optional). The JSON
   schema shows one object made by `merged()`: a field is required only when both shapes
   require it, and a field whose rules differ between the two takes a union of both, so
   neither action's rule refuses a value the other allows. The superRefine then parses
   the object with the exact shape of the action. `create` with an `id` is refused. An
   update with no fields fails in the builder. `null` clears a field only where the
   update shape takes null. Create-only fields (for example `initialSalary`,
   `endPreviousJobs`, `bufferTargetAmount`) are only in the create shape, so update
   refuses them. An update that renames (`company_owner`, `company_plan`) needs `name`.
   `newId` makes ids as the app does: `makeId('bon')`, `makeId('ot')`, `makeId('res')`,
   `makeId('sh')` or `crypto.randomUUID()`. The OTP record reads the time from bonus and
   overtime ids (`mcp/writeIds.test.ts`). No upsert guesses from an id.
3. **Every other action has its own object.** An action that takes fields gets one nested
   object (`object` + `shape`). Never flat fields at the top. Two actions may share an
   object only with the same fields (`undo` and `restore` share `revision`; build.ts
   throws otherwise). `mayOmit: true` lets the call leave the object out (the action
   then gets `{}`); only for an action where every key is optional (build.ts throws
   otherwise), today `monthly_work` action `run` and two `edit_company_model` actions.
   **Rows a read returns are taken back by the write:** when an action takes a list
   that a read shows (earmarks, co-owners, history months, payslip lines, model
   owners), it accepts each row as the read gives it. A derived field (for example
   `active` on an earmark) is accepted and dropped, not refused.
4. **All deletes in one tool.** `delete_record` is a flat object: `kind` and the keys that
   kind needs. Most kinds take `id`; `payslip` and `history_month` take `month`; `rule`
   takes `type` + `id`; `company_ownership` takes `owner` + `company`; `bank_account_data`
   takes `key`; `transaction` takes `id` or `ids`; the three company kinds also take
   `planId`. A key the kind does not take is refused. A delete of more than one record
   needs `confirm: true` (`confirmKey`). Kinds that share a key name must use the same
   schema object (`recordId`, `recordMonth`, `confirmKey`, or one `const` in the area
   file): build.ts throws when two kinds take one key with different schemas. A kind may
   have `prepare()` for a lookup outside the data (the bank status).
5. **Names.** Record kinds and objects use the old tool's noun: `savings_account`,
   `company_plan`, `second_home_scenario`, `history_month`, never `account`, `plan`,
   `scenario` or `month`. The same name in `edit_*` and in `delete_record`. No action
   name in two tools (tested). Tool names are snake_case, at most 40 characters, no dots.
   No aliases for old names.
6. **Schema shape.** A strict object at the top, strict at every depth (use
   `z.strictObject` for every inner object; the only loose one is
   `import_data.holdings.targets`). No union at the top. One superRefine on the top
   object checks what depends on the action or view: exactly the object the action
   takes, none for an action without fields; for a read, the arguments the view needs
   and none it does not take. In a read tool, views that share an argument name must
   use the same schema object (build.ts throws otherwise). The default view is the view
   of the old tool with the same name (`defaultView`); a read with one view has it as
   the default; otherwise `view` is required. A nested object sent as a JSON string is
   parsed (`z.preprocess` in `nested()`).
7. **Descriptions.** `about` is the first sentence and holds the words a search needs.
   Then build.ts adds one line per view, action or record kind (`line`), the `notes`,
   the undo line and one `Example:` made from the first entry's `example`. A description
   stays under 3 600 characters and a whole tool definition under 20 000 (tested). A tool
   over the limit splits in two inside its area. Field rules go in each field's
   `describe()`, not in the tool text. **Examples:** every view, record kind, action and
   delete kind has an `example` that parses and runs on the golden start data
   (`startData()` in `mcp/golden/cases.ts`; it has the ids `g2`, `s1`, `d2`, `co-ops`,
   `plan-1` and so on). No example may be an eval oracle call, delete the same record as
   an eval oracle delete, or use a name, label or other free text that is in an eval
   prompt (tested in "examples give away no eval answer").
8. **Results.** JSON as text (`jsonResult`), no `outputSchema`, no `structuredContent`.
   A write goes through `run()` (`{ ok, rev, changed, undo }`) or `runReport()` for a
   large write (`{ ok, rev, changedFields, ...report, undo }`). A builder that throws
   saves nothing and its message goes back as the error. A list that is cut says how
   many rows it returns of how many there are. Results stay well under 25 000 tokens. Every id a write needs comes from a read view, and the
   id field's `describe()` names that view (`from get_assets view summary debts`).
9. **Annotations.** `title` and all four hints set by hand on every tool (tested). Reads
   are `readOnlyHint: true`, `idempotentHint: true`. Create is never idempotent. A tool
   takes the most careful hint of what it does, so every `edit_*` tool is
   `destructiveHint: true`. `openWorldHint: true` when a call fetches outside data
   (bank sync, Brønnøysund, the policy rate, occupation pay, SSB inflation).
10. **Guards stay per action.** `guard: settled` wraps the build of `update_settings`,
    `update_assumptions` and `update_employer_cost`. `assertPostingsSettled` runs inside
    the build of `update_balances`, `update_mortgage`, `edit_pension`, the holdings import
    (always), and `set_mode` and `set_bsu_used` (when the value changes). A guard wraps
    `build`, never `call` (build.ts throws). Never put a guard on a whole tool.
11. **Undo, said honestly.** Every write returns `rev`, and `undo` action `undo` with it
    reverts it. Undo cannot reverse `disconnect_bank`, `bank` action `set_auto_sync` or
    `import_market_data`: such a tool sets `undoLine: ''` and its `notes` say so.
    `disconnect_bank` has `requiresUserInteraction` and a `confirm: z.literal(true)`
    field for clients that do not read `_meta`.
12. **Server instructions.** Made by `serverInstructions(AREAS, RULES)`: one line per area
    from each tool's `purpose`, then `RULES` in `index.ts`. Under 3 600 characters
    (tested). The market tools are listed "if its tools are shown"; their own
    descriptions stand alone.
13. **Always loaded.** Only `get_overview`, `get_budget`, `query_transactions` and `undo`
    have `alwaysLoad` (the test pins the list). The rest load through tool search.
14. **Tool-name scan.** `areas.test.ts` reads every `.ts` and `.md` file in `mcp/`. An old
    tool name that is not a current tool fails, unless it is also a current view,
    action or delete kind and stands as
    `<tool> action <name>` or `<tool> view <name>` (backticks around the names are
    allowed), or in code as `'<tool>'` with `action: '<name>'` or `view: '<name>'` on the
    same line, or is declared as `name: '<name>'` in an area file. A word after `view`,
    `action` or `kind` up to 30 characters after a tool name must be a real view, action
    or delete kind (`delete_record kind <kind>`). Skipped: `golden/cases.ts`,
    `golden/golden.integration.test.ts`, `golden/recorded/`, `eval/results/`, and the
    README blocks between `<!-- BEGIN ... -->` and `<!-- END ... -->`.

## Checklists

Every change ends with: `npx tsx mcp/areas/readme.ts` (the README tables), then the
verify below. Use demo data only.

### A new view

1. `mcp/derive.ts` (or `deriveExtra.ts`): the read, from the app's `src/lib` code. Money
   maths goes in `src/lib/` with unit tests (CLAUDE.md). Test: `mcp/tools.test.ts` or
   `mcp/deriveExtra.test.ts`.
2. `mcp/areas/<area>.ts`: a `view({ name, line, args, run, example })` in the read tool's
   `views`. `args` are flat; an argument name another view of the tool also takes uses
   the same schema object (rule 6). Do not change `defaultView`.
   Checked by `areas.test.ts`: the schema walk, the superRefine, the sizes, "every
   example parses", the examples against the eval.
3. The ids the view returns: name the view in the write tools' id fields (rule 8).
4. `mcp/golden/cases.ts`: a case `c('<id>', '<tool>', { view: '<view>', ... })`. Record
   only the new file (see "Verify").
5. Optional for a feature the user will ask about: an eval task in `mcp/eval/tasks.ts`
   whose oracle passes.

### A new action

1. `mcp/mutations.ts`: a pure builder that changes only its slice and returns
   `FieldChange[]`. Test: `mcp/mutations.test.ts` (the rest of the blob stays
   byte-identical).
2. `mcp/areas/<area>.ts`: an `action({ name, line, object, shape, build, example })` in
   the write tool's `actions`. The name is new in every tool (tested). The object is the
   noun (rule 5). `call` instead of `build` only when the action does more than one
   build (a server call, a lookup first, `runReport`). `mayOmit` only when every key is
   optional.
3. When the change can move what posts this month: add `guard: settled` or call
   `assertPostingsSettled` in the build (rule 10), and add the action to `WAITS` or the
   `guarded` list in `areas.test.ts` ("guards stay per action"). Without a guard, its
   example must run while a catch-up waits; give it a `PREPARE` entry there if it needs
   other start data.
4. When the object takes rows a read returns: accept them as the read gives them
   (rule 3), with a test under "rows a read returns are taken back by the write" in
   `areas.test.ts`.
5. A call that fetches outside data: `openWorldHint: true` on the tool. A change undo
   cannot reverse: `notes` and `undoLine: ''` (rule 11).
6. `mcp/golden/cases.ts`: a case for the action, and one for a refusal when it has one.
7. `mcp/areas/index.ts` `RULES`: only when the action changes a rule for every tool.

### A new record kind and its delete kind

1. `mcp/mutations.ts`: the add, update and delete builders. Tests: `mcp/mutations.test.ts`.
2. `mcp/areas/<area>.ts`: a `recordKind({ name, line, create, update, newId, build,
   example: { create, update } })` in the write tool's `kinds`.
   - `create`: no `id`; required fields required.
   - `update`: `id: z.string().min(1).describe("For update only: the <noun>'s id (from <tool> view <view>).")`,
     the other fields optional; `.nullable()` only where null clears the field.
   - `newId`: as the app makes the id (rule 2). If the id carries meaning, add a test to
     `mcp/writeIds.test.ts`.
   - `build(blob, input)`: `input.create` tells create from update; `fieldsOf(input)`
     drops the flag.
   - `prepare(input)` only for a lookup outside the data before the write (the policy
     rate for a second-home scenario). Its result is the build's third argument; the
     build stays pure and synchronous.
   - The `line` says where the ids come from (`ids in <tool> view <view>`) and what create
     needs.
   Checked by `areas.test.ts`: "create takes no id, update needs one", "create takes
   every value its own shape takes", the schema walk.
3. The same area file: a `deleteKind({ name, line, keys, build, example })` in `deletes`,
   with the same `name` as the record kind. Keys from `recordId`, `recordMonth`,
   `confirmKey` (rule 4). `confirm` when it deletes more than one record. The example
   must not delete a record that an eval oracle deletes.
4. The read view returns each record with its `id`.
5. `mcp/golden/cases.ts`: cases for create, update, delete, and an unknown id.

### A new field

1. The builder in `mcp/mutations.ts` stores it; a test in `mcp/mutations.test.ts`.
2. The shape in the area file, with `describe()` for its rules and range. In a record
   kind: in both shapes when both take it (`Required on create.` in the description when
   create needs it), only in `create` when it is create-only (`Create only.`).
3. The read returns it, so the model can read before it writes.
4. New persisted state (a new key in the saved blob): follow CLAUDE.md "Data flow rules"
   (`FinanceContext.tsx`, `src/lib/payloadRegistry.ts`, the server's `POST /api/data`
   check).
5. When the field can move what posts this month: the guard refuses only that field
   (rule 10); add a case to "a due posting refuses only the fields that change what
   posts" in `areas.test.ts`.
6. The description sizes (rule 7) stay under the limits; `areas.test.ts` tells you.
7. A golden case when the field changes a result.

### A new tool (rare)

Prefer a view or an action in the area's tools. A new tool also needs: an entry in
`mapping.json` (`name`, `kind`, `domain`, `purpose`, `step: 5`, `old: []`), a golden case,
the counts in `areas.test.ts` ("39 tools are registered") and the count in the
`mcp/README.md` "Tools" text. `alwaysLoad` only with the user's yes (rule 13).

## Verify

1. The full verify, from the repo root:
   `npx tsc -b && npx tsc -p mcp/tsconfig.json --noEmit && npm run lint && npm test`.
   For a quick loop: `npx vitest run mcp/areas mcp/mutations.test.ts mcp/writeIds.test.ts`.
2. The README tables: `npx tsx mcp/areas/readme.ts`; `mcp/areas/readme.test.ts` fails
   while they are out of date.
3. The golden test (part of `npm test`): `npx vitest run mcp/golden`. It runs every case
   on a throwaway server with no network. Record a new case only:
   `GOLDEN_UPDATE=1 npx vitest run mcp/golden -t '<case id>$'`, then check that
   `git status mcp/golden/recorded` shows only the new file. Never run `GOLDEN_UPDATE=1`
   over existing files without a reason in the PR body: a changed recorded file is a
   changed behaviour, and the reviewer must see why.
4. The oracle (free, no model): `npx tsx mcp/eval/oracle.ts`. Every eval task's
   reference solution must pass its check. After a change to a call shape, update the
   oracle calls in `mcp/eval/tasks.ts`.
5. The eval (`mcp/eval/README.md`): `npx tsx mcp/eval/run.ts` runs a real model and uses
   the user's Claude plan, so CI never runs it. Run it only with the user's yes. Ask for
   it when a change can change which tool the model picks or how it calls it: tool
   names, `about` or `line` text, the server instructions, the shape of a schema. Run
   the old code (the base commit in a worktree) and the new code on the same day, from
   the same start data. A new field or a new action alone needs the oracle, not a run.

## Safety

- Never touch real data. Do not call the `mcp__headroom__*` tools while you build or test:
  they reach the user's real instance. Do not point `HEADROOM_URL` at
  `localhost:8080`, `localhost:3001` or any running app, and never POST to it.
- Use throwaway servers only: the golden test, the eval harness and `oracle.ts` start
  their own with their own `DATA_DIR`; by hand,
  `DATA_DIR=$(mktemp -d) PORT=3999 node server/index.js`. `areas.test.ts` mocks
  `mcp/client.ts` and sets `HEADROOM_URL=http://127.0.0.1:9`.
- Demo data only in examples, golden cases and eval tasks: no real names, employers or
  figures. The repo is public.
