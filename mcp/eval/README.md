# MCP eval

Measures how well Claude uses the Headroom MCP tools on real tasks. Each task runs through
`claude -p` with only the Headroom MCP, against its own throwaway server, and is graded on the
outcome: the saved data for a write task, the answer for a read task.

It uses Claude plan usage, so CI never runs it. Run it by hand before and after a change to the
tools, on the same day (the start data and some reads follow today's month).

## Run

```bash
npx tsx mcp/eval/oracle.ts                    # free: every task's reference solution passes its check
npx tsx mcp/eval/run.ts --probe               # one session: proves the isolation (no tasks)
npx tsx mcp/eval/run.ts --label <name>        # all tasks, tool search on and off, 1 run each
npx tsx mcp/eval/run.ts --label <name> --arm search --runs 10 W5 W6   # some tasks, more runs
```

Results go to `results/<label>.json`: per run, pass or fail and why, the MCP calls, ToolSearch
calls, tool errors, tokens, cost and time. A run with a harness error (isolation, permission,
rate limit, timeout) is not graded.

## Files

| File | What it does |
| --- | --- |
| `tasks.ts` | The tasks: prompt, reference solution in today's tools, the fields it may change, the check |
| `oracle.ts` | Runs the reference solutions with no model; a task whose oracle fails is a broken task |
| `run.ts` | Runs the tasks through `claude -p` and grades them |
| `startData.ts` | Builds the start data once (`.out/start`): `mcp/fixture.ts` plus two companies and a plan |
| `server.ts` | A throwaway server: own `DATA_DIR` and port; monthly work, backups and bank sync off |
| `mcpGuard.ts` | Starts the MCP only for `http://127.0.0.1:<port>` and never for ports 8080 or 3001 |
| `grade.ts` | Grading helpers (diff by id, numbers written the Norwegian or English way) |

## Safety and isolation

- Never live data: each run has its own server on a copy of the start data. `mcpGuard.ts`
  refuses any other address.
- `claude -p` runs in an empty temp folder with a clean environment, `--restricted`,
  `--strict-mcp-config`, `--setting-sources ""`, `--tools ToolSearch` and only
  `mcp__headroom` allowed. The `init` event is checked on every run.
- Demo data only. No real figures in tasks or results.

## Adding a task

Add it to `tasks.ts` with a reference solution, run `oracle.ts` until it passes, then run it
through `run.ts`. When the tools change, update the reference solutions to the new tools.
