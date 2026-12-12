// The MCP server for an eval trial. It refuses to start unless HEADROOM_URL is
// a throwaway server on this machine: http://127.0.0.1:<port> with a port in the
// OS's ephemeral range, where no real instance listens (8080, 3001 and the
// desktop app's 3737-3756 are all below it). So a wrong config never reaches
// real data.

import { pathToFileURL } from 'node:url';
import { MIN_EVAL_PORT } from './ports';

const url = process.env.HEADROOM_URL ?? '';
const m = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url);
if (!m || Number(m[1]) < MIN_EVAL_PORT || process.env.HEADROOM_EVAL !== '1') {
  process.stderr.write(`headroom-eval: refusing to start the MCP for HEADROOM_URL="${url}"\n`);
  process.exit(1);
}
// HEADROOM_EVAL_MCP: another checkout's mcp/server.ts (run.ts --tools).
await import(process.env.HEADROOM_EVAL_MCP ? pathToFileURL(process.env.HEADROOM_EVAL_MCP).href : '../server');
