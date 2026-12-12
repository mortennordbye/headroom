// The MCP server for an eval trial. It refuses to start unless HEADROOM_URL is
// a throwaway server on this machine (http://127.0.0.1:<port>, not a port of a
// real instance), so a wrong config can never reach real data.

const url = process.env.HEADROOM_URL ?? '';
const m = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url);
if (!m || ['8080', '3001'].includes(m[1]) || process.env.HEADROOM_EVAL !== '1') {
  process.stderr.write(`headroom-eval: refusing to start the MCP for HEADROOM_URL="${url}"\n`);
  process.exit(1);
}
await import('../server');
