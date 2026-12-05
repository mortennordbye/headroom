/**
 * Latest prices for the holdings card ("Beholdning"), from Yahoo Finance.
 *
 *   https://query2.finance.yahoo.com/v1/finance/search?q={isin}   ISIN -> ticker
 *   https://query1.finance.yahoo.com/v8/finance/chart/{ticker}    latest price
 *
 * Free and without a key, but not an official API: it can change without
 * notice. The caller (server/index.js) caches results and serves the last
 * price when Yahoo fails; the card then falls back to the imported prices.
 * Only an ISIN leaves the server, never an amount. Each call has a timeout and
 * a body size cap, and only allowlisted fields leave this module.
 */

const SEARCH_URL = 'https://query2.finance.yahoo.com/v1/finance/search';
const CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 500_000;
const QUOTE_TYPES = new Set(['EQUITY', 'ETF', 'MUTUALFUND']);

/** Two letters, nine letters or digits, one check digit. */
const isValidIsin = (s) => typeof s === 'string' && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(s);
const isValidSymbol = (s) => typeof s === 'string' && /^[A-Z0-9][A-Z0-9.=^-]{0,23}$/i.test(s);

/** An upstream failure with a fixed reason (safe to log). */
class PriceError extends Error {
  constructor(reason) {
    super(`prices ${reason}`);
    this.reason = reason;
  }
}

async function getJson(url) {
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    throw new PriceError(err && err.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new PriceError(`status ${res.status}`);
  }
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) throw new PriceError('body too large');
  try {
    return JSON.parse(text);
  } catch {
    throw new PriceError('bad json');
  }
}

/** The first share, ETF or fund ticker Yahoo has for the ISIN, or null. */
function parseSearch(data) {
  const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
  const hit = quotes.find((q) => q && QUOTE_TYPES.has(q.quoteType) && isValidSymbol(q.symbol));
  return hit ? hit.symbol : null;
}

/** { price, currency, at } from a chart answer. Throws when a field is missing. */
function parseChart(data) {
  const meta = data?.chart?.result?.[0]?.meta;
  const price = meta?.regularMarketPrice;
  const time = meta?.regularMarketTime;
  const currency = meta?.currency;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) throw new PriceError('no price');
  if (typeof time !== 'number' || !Number.isFinite(time)) throw new PriceError('no time');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new PriceError('no currency');
  return { price, currency, at: new Date(time * 1000).toISOString() };
}

async function lookupSymbol(isin) {
  if (!isValidIsin(isin)) throw new PriceError('invalid isin');
  const url = new URL(SEARCH_URL);
  url.search = new URLSearchParams({ q: isin, quotesCount: '5', newsCount: '0' }).toString();
  return parseSearch(await getJson(url.toString()));
}

async function fetchQuote(symbol) {
  if (!isValidSymbol(symbol)) throw new PriceError('invalid symbol');
  return parseChart(await getJson(`${CHART_URL}${encodeURIComponent(symbol)}?range=5d&interval=1d`));
}

module.exports = { isValidIsin, isValidSymbol, parseSearch, parseChart, lookupSymbol, fetchQuote };
