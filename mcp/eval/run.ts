// The MCP eval: each task through `claude -p` with only the Headroom MCP,
// against its own throwaway server, graded on the saved data (writes) or the
// answer (reads). It costs Claude plan usage, so it is never run by CI.
//
//   npx tsx mcp/eval/run.ts --label baseline [--arm search|nosearch|both]
//     [--runs 1] [--parallel 2] [--tools <checkout>] [--probe] [TASK_ID ...]
//
// --probe runs one isolation check and no tasks. Results go to
// mcp/eval/results/<label>.json, rewritten after every run, so a crash keeps
// what was spent. Demo data only; never live data.

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { changedKeys, type Blob } from './grade';
import { runOracles, type OracleResult } from './oracle';
import { REPO, dispose, startServer } from './server';
import { TASKS, type Task } from './tasks';

const MODEL = 'claude-opus-5-5';
const EFFORT = 'high';
// --tools <checkout>: the model gets that checkout's MCP server (the old tools, for a
// before-and-after run on the same day); the oracles and grading stay on this one.
let TOOLS_DIR = '';
/** A run that takes longer than this is stopped and counted as a harness error. */
const TRIAL_TIMEOUT_MS = 10 * 60_000;

type Arm = 'search' | 'nosearch';

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Trial {
  task: string;
  arm: Arm;
  run: number;
  pass: boolean;
  /** Why the task failed; null when it passed. */
  why: string | null;
  /**
   * A problem with the run itself (isolation, permission, rate limit, a crash
   * in the harness): not graded. A timeout or a missing answer is a failure.
   */
  harnessError: string | null;
  mcpCalls: string[];
  /** Each MCP call in order: its arguments, and the error text when the call failed. */
  toolLog: { name: string; input: unknown; error?: string }[];
  toolSearchCalls: number;
  toolErrors: number;
  usage: Usage;
  costUsd: number;
  durationMs: number;
  answer: string;
}

interface StreamEvent {
  type: string;
  subtype?: string;
  tools?: string[];
  mcp_servers?: { name: string; status: string }[];
  plugins?: unknown[];
  message?: { content?: { type: string; name?: string; is_error?: boolean }[] | string };
  result?: string;
  is_error?: boolean;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  total_cost_usd?: number;
  duration_ms?: number;
  permission_denials?: unknown[];
}

/** What the `init` event must show, or the run is not isolated. */
function isolationProblem(init: StreamEvent | undefined): string | null {
  if (!init) return 'no init event';
  const servers = init.mcp_servers ?? [];
  if (servers.length !== 1 || servers[0].name !== 'headroom') return `MCP servers: ${JSON.stringify(servers)}`;
  if (servers[0].status !== 'connected') return `the headroom MCP is ${servers[0].status}`;
  const other = (init.tools ?? []).filter((t) => t !== 'ToolSearch' && !t.startsWith('mcp__headroom__'));
  if (other.length) return `other tools: ${other.join(', ')}`;
  // Plugins built into Claude Code itself (path "builtin") are the same in every
  // run; any other plugin means the user's setup leaked in.
  const plugins = (init.plugins ?? []) as { path?: string }[];
  if (plugins.some((p) => p.path !== 'builtin')) return `plugins: ${JSON.stringify(plugins)}`;
  return null;
}

/** One `claude -p` session: the turns in order, against the server at `base`. */
async function runClaude(turns: string[], base: string, arm: Arm): Promise<{ events: StreamEvent[]; stderr: string; timedOut: boolean }> {
  const work = mkdtempSync(join(tmpdir(), 'hr-eval-cwd-'));
  const config = join(mkdtempSync(join(tmpdir(), 'hr-eval-cfg-')), 'mcp.json');
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: {
        headroom: {
          command: join(REPO, 'node_modules', '.bin', 'tsx'),
          args: [join(REPO, 'mcp', 'eval', 'mcpGuard.ts')],
          env: { HEADROOM_URL: base, HEADROOM_EVAL: '1', ...(TOOLS_DIR && { HEADROOM_EVAL_MCP: join(TOOLS_DIR, 'mcp', 'server.ts') }) },
        },
      },
    }),
  );
  const env: Record<string, string> = {
    HOME: process.env.HOME ?? '',
    PATH: process.env.PATH ?? '',
    USER: process.env.USER ?? '',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    DISABLE_AUTOUPDATER: '1',
  };
  if (arm === 'nosearch') env.ENABLE_TOOL_SEARCH = 'false';
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--mcp-config', config, '--strict-mcp-config', '--restricted', '--setting-sources', '',
    '--disable-slash-commands', '--tools', 'ToolSearch', '--allowedTools', 'mcp__headroom',
    '--permission-prompts', 'none', '--model', MODEL, '--effort', EFFORT, '--no-session-persistence',
  ];
  const child = spawn('claude', args, { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const events: StreamEvent[] = [];
  let stderr = '';
  child.on('error', (e) => (stderr += `spawn error: ${e.message}\n`));
  child.stdin.on('error', (e) => (stderr += `stdin error: ${e.message}\n`));
  let buf = '';
  let next = 0;
  const send = () => {
    if (next < turns.length) child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turns[next++] } }) + '\n');
    else child.stdin.end();
  };
  child.stdout.on('data', (d: Buffer) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const e = JSON.parse(line) as StreamEvent;
        events.push(e);
        if (e.type === 'result') send();
      } catch {
        /* not JSON */
      }
    }
  });
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
    setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
  }, TRIAL_TIMEOUT_MS);
  send();
  await new Promise<void>((resolve) => child.on('close', () => resolve()));
  clearTimeout(timer);
  rmSync(work, { recursive: true, force: true });
  rmSync(join(config, '..'), { recursive: true, force: true });
  return { events, stderr, timedOut };
}

async function trial(o: OracleResult, startDir: string, arm: Arm, run: number): Promise<Trial> {
  const task: Task = o.task;
  const turns = Array.isArray(task.prompt) ? task.prompt : [task.prompt];
  const s = await startServer(startDir);
  const t0 = Date.now();
  try {
    const start = await s.getBlob();
    const before = start.blob as Blob;
    const { events, stderr, timedOut } = await runClaude(turns, s.base, arm);
    const end = await s.getBlob();
    const after = end.blob as Blob;
    const results = events.filter((e) => e.type === 'result');
    const calls = events
      .filter((e) => e.type === 'assistant' && Array.isArray(e.message?.content))
      .flatMap((e) => (e.message!.content as { type: string; name?: string }[]).filter((c) => c.type === 'tool_use').map((c) => c.name ?? ''));
    const toolErrors = events
      .filter((e) => e.type === 'user' && Array.isArray(e.message?.content))
      .flatMap((e) => (e.message!.content as { type: string; is_error?: boolean }[]).filter((c) => c.type === 'tool_result' && c.is_error)).length;
    // The arguments of each MCP call and, for a failed one, the start of its
    // error text, so a failure in the results can be read without a transcript.
    type Use = { type: string; id?: string; name?: string; input?: unknown };
    type Res = { type: string; tool_use_id?: string; is_error?: boolean; content?: string | { type: string; text?: string }[] };
    const errors = new Map<string, string>();
    for (const e of events) {
      if (e.type !== 'user' || !Array.isArray(e.message?.content)) continue;
      for (const c of e.message.content as Res[]) {
        if (c.type !== 'tool_result' || !c.is_error || !c.tool_use_id) continue;
        const text = typeof c.content === 'string' ? c.content : (c.content ?? []).map((x) => x.text ?? '').join(' ');
        errors.set(c.tool_use_id, text.slice(0, 400));
      }
    }
    const toolLog = events
      .filter((e) => e.type === 'assistant' && Array.isArray(e.message?.content))
      .flatMap((e) => (e.message!.content as Use[]).filter((c) => c.type === 'tool_use' && c.name?.startsWith('mcp__headroom__')))
      .map((c) => ({ name: c.name!.replace('mcp__headroom__', ''), input: c.input, ...(errors.has(c.id ?? '') ? { error: errors.get(c.id!) } : {}) }));
    const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const r of results) {
      usage.input += r.usage?.input_tokens ?? 0;
      usage.output += r.usage?.output_tokens ?? 0;
      usage.cacheRead += r.usage?.cache_read_input_tokens ?? 0;
      usage.cacheWrite += r.usage?.cache_creation_input_tokens ?? 0;
    }
    const answer = results.at(-1)?.result ?? '';
    const denials = results.flatMap((r) => r.permission_denials ?? []);
    // A plan usage limit ends the run with a normal-looking answer, so it is matched on
    // the CLI's own line ("You've hit your 5-hour limit · resets 3pm (...)"), never on
    // free answer text such as "you would hit your credit card limit".
    const usageLimit = /^You['’]ve hit your [\w -]{0,20}limit · resets\b/.test(answer.trim());
    const rateLimited = (/rate.?limit|429|overloaded/i.test(answer + stderr) && results.some((r) => r.is_error)) || usageLimit;
    const harnessError =
      isolationProblem(events.find((e) => e.type === 'system' && e.subtype === 'init')) ||
      (denials.length ? `permission denials: ${JSON.stringify(denials)}` : null) ||
      (rateLimited ? 'rate limited' : null) ||
      (/spawn error/.test(stderr) ? stderr.slice(0, 300) : null);
    const extra = changedKeys(before, after).filter((k) => !task.mayChange.includes(k));
    // A run that loops until the timeout, or ends without an answer to each
    // turn, fails: a tool design that makes the model loop must look worse.
    const why = harnessError
      ? null
      : timedOut
        ? 'timed out'
        : results.length !== turns.length
          ? `${results.length} answers for ${turns.length} turns`
          : extra.length
            ? `changed fields it may not: ${extra.join(', ')}`
            : task.check({ before, after, answer, oracleText: o.text, oracleAfter: o.after, revBefore: start.rev, revAfter: end.rev });
    return {
      task: task.id,
      arm,
      run,
      pass: !harnessError && !why,
      why,
      harnessError,
      mcpCalls: calls.filter((c) => c.startsWith('mcp__headroom__')).map((c) => c.replace('mcp__headroom__', '')),
      toolLog,
      toolSearchCalls: calls.filter((c) => c === 'ToolSearch').length,
      toolErrors,
      usage,
      // total_cost_usd is the session's total so far, so the last one counts.
      costUsd: results.at(-1)?.total_cost_usd ?? 0,
      durationMs: Date.now() - t0,
      answer: answer.slice(0, 2000),
    };
  } finally {
    await dispose(s);
  }
}

/** Run `jobs` with at most `n` at a time. */
async function pool<T>(jobs: (() => Promise<T>)[], n: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, jobs.length) }, async () => {
      while (i < jobs.length) {
        const k = i++;
        out[k] = await jobs[k]();
      }
    }),
  );
  return out;
}

const PROBE_PROMPT =
  'Answer in one line, with no tool calls. List the instruction files or memory you were given before this message ' +
  '(for example CLAUDE.md files, user instructions, writing-style rules or memory notes), or say NONE.';

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name: string, dflt: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const flagValues = new Set(['label', 'arm', 'runs', 'parallel', 'tools'].map((n) => opt(n, '')).filter(Boolean));
  const only = argv.filter((a) => !a.startsWith('--') && !flagValues.has(a));
  const label = opt('label', 'run');
  const arms: Arm[] = opt('arm', 'both') === 'both' ? ['search', 'nosearch'] : [opt('arm', 'search') as Arm];
  const runs = Number(opt('runs', '1'));
  const parallel = Number(opt('parallel', '2'));
  TOOLS_DIR = opt('tools', '') && resolve(opt('tools', ''));
  if (TOOLS_DIR && !existsSync(join(TOOLS_DIR, 'mcp', 'server.ts'))) throw new Error(`--tools: no mcp/server.ts in ${TOOLS_DIR}`);
  const tasks = TASKS.filter((t) => !only.length || only.includes(t.id));

  const { startDir, results: oracles } = await runOracles(tasks);
  const broken = oracles.filter((o) => o.why);
  if (broken.length) throw new Error(`broken tasks (fix them first): ${broken.map((o) => `${o.task.id}: ${o.why}`).join('; ')}`);

  if (argv.includes('--probe')) {
    const s = await startServer(startDir);
    try {
      const { events, stderr } = await runClaude([PROBE_PROMPT], s.base, 'search');
      const init = events.find((e) => e.type === 'system' && e.subtype === 'init');
      console.log(JSON.stringify(init, null, 1));
      console.log('isolation:', isolationProblem(init) ?? 'ok');
      console.log('answer:', events.filter((e) => e.type === 'result').at(-1)?.result);
      if (stderr) console.log('stderr:', stderr.slice(0, 1000));
    } finally {
      await dispose(s);
    }
    return;
  }

  const dir = join(import.meta.dirname, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${label}.json`);
  const meta = {
    label,
    date: new Date().toISOString(),
    commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO }).toString().trim(),
    ...(TOOLS_DIR && { tools: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: TOOLS_DIR }).toString().trim() }),
    claudeVersion: execFileSync('claude', ['--version']).toString().trim(),
    model: MODEL,
    effort: EFFORT,
  };
  const done: Trial[] = [];
  const save = () => writeFileSync(file, JSON.stringify({ ...meta, trials: done }, null, 1) + '\n');

  const jobs = tasks.flatMap((t) => {
    const o = oracles.find((x) => x.task.id === t.id)!;
    return arms.flatMap((arm) => Array.from({ length: runs }, (_, r) => async () => {
      let tr: Trial;
      try {
        tr = await trial(o, startDir, arm, r + 1);
        if (tr.harnessError === 'rate limited') {
          await new Promise((res) => setTimeout(res, 120_000));
          tr = await trial(o, startDir, arm, r + 1);
        }
      } catch (e) {
        // A crash in one run is recorded, and the others go on.
        tr = {
          task: t.id, arm, run: r + 1, pass: false, why: null, harnessError: `harness crash: ${(e as Error).message}`,
          mcpCalls: [], toolLog: [], toolSearchCalls: 0, toolErrors: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 0, answer: '',
        };
      }
      console.log(`${tr.harnessError ? 'ERR ' : tr.pass ? 'pass' : 'FAIL'} ${tr.task.padEnd(4)} ${arm.padEnd(8)} calls=${tr.mcpCalls.length} search=${tr.toolSearchCalls} ${tr.harnessError ?? tr.why ?? ''}`);
      done.push(tr);
      save();
      return tr;
    }));
  });
  const trials = await pool(jobs, parallel);
  const graded = trials.filter((t) => !t.harnessError);
  console.log(`\n${graded.filter((t) => t.pass).length}/${graded.length} passed, ${trials.length - graded.length} harness errors → ${file}`);
}

await main();
process.exit(0);
