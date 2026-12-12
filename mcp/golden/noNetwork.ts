// Preloaded into the golden test's throwaway server (node --import). A fetch to
// any host but this machine fails as it does offline and is reported on
// stderr, so the test can prove that no case reached the network and that the
// recorded results do not depend on it.

const realFetch = globalThis.fetch;

function blockedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init);
  process.stderr.write(`[golden] network blocked: ${url.hostname}\n`);
  return Promise.reject(new TypeError('fetch failed'));
}

globalThis.fetch = blockedFetch;
