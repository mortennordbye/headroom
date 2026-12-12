// Runs each task's reference solution (today's tools, no model) against the
// start data and its check. A task whose oracle fails is a broken task, not a
// model failure. Free: no Claude usage. run.ts uses it too, for the saved data
// that a date-dependent task (the monthly work) must match on the same day.
//
//   npx tsx mcp/eval/oracle.ts [--rebuild] [TASK_ID ...]

import { buildStartData } from './startData';
import { dispose, evalPort, startServer } from './server';
import { changedKeys, type Blob } from './grade';
import { TASKS, type Task } from './tasks';

/** The oracle's stand-in answer: a read task's ANSWER line (its check also needs a tool result that names the figure). */
const oracleAnswer = (task: Task, text: string) => (task.expect === undefined ? text : `${text}\nANSWER: ${task.expect}`);

export interface OracleResult {
  task: Task;
  before: Blob;
  after: Blob;
  text: string;
  /** null when the reference solution passes its own check. */
  why: string | null;
}

/** Run the oracles of `tasks`. The MCP client keeps its first URL, so call this once per process. */
export async function runOracles(tasks: Task[], rebuild = false): Promise<{ startDir: string; results: OracleResult[] }> {
  const port = await evalPort();
  process.env.HEADROOM_URL = `http://127.0.0.1:${port}`;
  process.env.HEADROOM_EVAL = '1';
  const startDir = await buildStartData(port, rebuild);
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { createServer } = await import('../createServer');
  const results: OracleResult[] = [];
  for (const task of tasks) {
    const s = await startServer(startDir, port);
    try {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await createServer().server.connect(a);
      const c = new Client({ name: 'eval-oracle', version: '1' });
      await c.connect(b);
      const start = await s.getBlob();
      const before = start.blob as Blob;
      const texts: string[] = [];
      let prev: Record<string, unknown> = {};
      let toolError = '';
      for (const step of task.oracle) {
        const call = typeof step === 'function' ? step(prev) : step;
        const r = (await c.callTool({ name: call.name, arguments: call.args ?? {} })) as { content: { text: string }[]; isError?: boolean };
        const text = r.content[0]?.text ?? '';
        texts.push(text);
        if (r.isError) toolError = `${call.name}: ${text}`;
        try {
          prev = JSON.parse(text);
        } catch {
          prev = {};
        }
      }
      await c.close();
      const end = await s.getBlob();
      const after = end.blob as Blob;
      const extra = changedKeys(before, after).filter((k) => !task.mayChange.includes(k));
      const text = texts.join('\n');
      const why = toolError || (extra.length ? `changed fields it may not: ${extra.join(', ')}` : task.check({ before, after, answer: oracleAnswer(task, text), oracleText: text, oracleAfter: after, revBefore: start.rev, revAfter: end.rev }));
      results.push({ task, before, after, text, why });
    } finally {
      await dispose(s);
    }
  }
  return { startDir, results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const only = args.filter((a) => !a.startsWith('--'));
  const { results } = await runOracles(TASKS.filter((t) => !only.length || only.includes(t.id)), args.includes('--rebuild'));
  for (const r of results) console.log(`${r.why ? 'FAIL' : 'ok  '} ${r.task.id.padEnd(4)} changed=[${changedKeys(r.before, r.after).join(',')}]${r.why ? `  ${r.why}` : ''}`);
  const failed = results.filter((r) => r.why).length;
  console.log(failed ? `${failed} task(s) broken` : 'all oracles pass');
  process.exit(failed ? 1 : 0);
}
