// Preloaded into the golden test's throwaway server (node --import). Every
// socket to a host other than this machine fails as it does offline and is
// reported on stderr, so the test can prove that no case reached the network
// and that the recorded results do not depend on it. Patching the socket
// covers fetch, http, https, tls and web-push alike.

import net from 'node:net';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

type Connect = (this: net.Socket, ...args: unknown[]) => net.Socket;
const proto = net.Socket.prototype as unknown as { connect: Connect };
const realConnect = proto.connect;

/** The host a connect() call goes to, or null for a local (Unix) socket path. */
function targetHost(args: unknown[]): string | null {
  // net.connect() passes its arguments on as one normalized array.
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === 'object') {
    const o = first as { host?: unknown; path?: unknown };
    if (typeof o.path === 'string' && o.path) return null;
    return typeof o.host === 'string' && o.host ? o.host : 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null; // connect(path)
  return typeof args[1] === 'string' && args[1] ? args[1] : 'localhost';
}

proto.connect = function connect(this: net.Socket, ...args: unknown[]) {
  const host = targetHost(args);
  if (host === null || LOOPBACK.has(host.replace(/^\[|\]$/g, ''))) return realConnect.apply(this, args);
  process.stderr.write(`[golden] network blocked: ${host}\n`);
  process.nextTick(() => this.destroy(new Error(`connect ECONNREFUSED ${host} (network blocked in the golden test)`)));
  return this;
};
