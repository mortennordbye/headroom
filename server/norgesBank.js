/**
 * Norges Bank client: the policy rate, and exchange rates (below). Queries the open-data SDMX REST API for the
 * key policy rate (styringsrente) and returns { period, rate } points.
 *
 *   https://data.norges-bank.no/api/data/IR/B.KPRA.SD.R?format=sdmx-json
 *
 * Dataflow IR (interest rates), series key B.KPRA.SD.R:
 *   FREQ=B (business day) · INSTRUMENT_TYPE=KPRA (key policy rate) ·
 *   TENOR=SD · UNIT_MEASURE=R. No authentication; free to use.
 *
 * SDMX-JSON (not json-stat): a single series lives under
 * data.dataSets[0].series[<key>].observations, keyed by observation index; the
 * period label for each index comes from
 * data.structure.dimensions.observation[TIME_PERIOD].values[index].
 *
 * The caller (server/index.js) caches results and throttles upstream attempts.
 * Node 18+ ships fetch globally; no external HTTP dep needed.
 */

const NB_BASE = 'https://data.norges-bank.no/api/data/IR/B.KPRA.SD.R';
const FETCH_TIMEOUT_MS = 10_000;

function buildUrl(lastN) {
  return `${NB_BASE}?format=sdmx-json&lastNObservations=${Math.floor(lastN)}`;
}

/**
 * Parse a Norges Bank SDMX-JSON response into { period, rate } points, sorted
 * ascending by period (ISO date). Non-numeric / missing observations are dropped.
 */
function parseSdmxJson(data) {
  const dataSet = data?.data?.dataSets?.[0];
  const series = dataSet?.series;
  const first = series && Object.values(series)[0];
  const observations = first?.observations;
  if (!observations) throw new Error('Norges Bank response missing series observations');

  const obsDims = data?.data?.structure?.dimensions?.observation || [];
  const timeDim = obsDims.find((d) => d.id === 'TIME_PERIOD') || obsDims[0];
  const periods = (timeDim?.values || []).map((v) => v.id || v.name);

  const points = [];
  for (const [idx, arr] of Object.entries(observations)) {
    const period = periods[Number(idx)];
    const raw = Array.isArray(arr) ? arr[0] : arr;
    const rate = typeof raw === 'number' ? raw : parseFloat(raw);
    if (period && Number.isFinite(rate)) points.push({ period, rate });
  }
  points.sort((a, b) => a.period.localeCompare(b.period));
  return points;
}

async function fetchJson(url, init) {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Norges Bank returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}

/** Fetch the last `lastN` observations of the key policy rate. */
async function fetchPolicyRate(lastN = 10) {
  const data = await fetchJson(buildUrl(lastN), { headers: { Accept: 'application/json' } });
  return parseSdmxJson(data);
}

// ── Exchange rates ──────────────────────────────────────────────
// Dataflow EXR, series key B.<currency>.NOK.SP (business day, spot): the
// official rate, published about 16:00 on each business day. Several currencies
// are joined with '+'. No authentication. Only currency codes and dates go out.
// A code it does not know, or no longer publishes, is left out of the answer and
// the others still come; the answer is 404 only when it has none of them.
//   https://data.norges-bank.no/api/data/EXR/B.EUR+SEK.NOK.SP?format=sdmx-json&startPeriod=…&endPeriod=…

const FX_BASE = 'https://data.norges-bank.no/api/data/EXR';
// The longest run of days without a rate (Easter, Christmas) is well inside
// this. An older rate belongs to a series that has ended, so it is not used.
const RATE_MAX_AGE_DAYS = 14;
// NOK for one unit. The lowest rate published since 1990 is 0.00035 (VND) and the
// highest 15.5 (XDR); outside this the response is broken.
const RATE_MIN = 0.00001;
const RATE_MAX = 1000;
const isIsoDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v));
const isCurrency = (v) => typeof v === 'string' && /^[A-Z]{3}$/.test(v);

function buildRatesUrl(currencies, firstDay, lastDay) {
  if (!currencies.length || !currencies.every(isCurrency) || !isIsoDay(firstDay) || !isIsoDay(lastDay)) {
    throw new Error('invalid exchange rate query');
  }
  const from = new Date(Date.parse(firstDay) - RATE_MAX_AGE_DAYS * 864e5).toISOString().slice(0, 10);
  return `${FX_BASE}/B.${currencies.join('+')}.NOK.SP?format=sdmx-json&startPeriod=${from}&endPeriod=${lastDay}`;
}

/**
 * Parse an EXR response into { currency, date, rate } points, `rate` in NOK for
 * ONE unit: UNIT_MULT is the power of ten the value is quoted for (2 = per 100
 * SEK). A series that does not clearly say currency, NOK and unit is left out.
 */
function parseExchangeRates(data) {
  const structure = data?.data?.structure;
  const series = data?.data?.dataSets?.[0]?.series;
  const dims = structure?.dimensions?.series;
  const attrs = structure?.attributes?.series;
  const days = structure?.dimensions?.observation?.find?.((d) => d?.id === 'TIME_PERIOD')?.values;
  if (!series || !Array.isArray(dims) || !Array.isArray(attrs) || !Array.isArray(days)) {
    throw new Error('Norges Bank response missing exchange rate series');
  }
  const at = (defs, idxs, id) => {
    const i = defs.findIndex((d) => d?.id === id);
    return defs[i]?.values?.[idxs?.[i]]?.id;
  };
  const points = [];
  for (const [key, s] of Object.entries(series)) {
    const idxs = key.split(':').map(Number);
    const currency = at(dims, idxs, 'BASE_CUR');
    const unit = String(at(attrs, s?.attributes, 'UNIT_MULT'));
    if (!isCurrency(currency) || at(dims, idxs, 'QUOTE_CUR') !== 'NOK' || !/^[0-6]$/.test(unit)) continue;
    for (const [i, obs] of Object.entries(s?.observations || {})) {
      const date = days[Number(i)]?.id;
      const rate = Number(Array.isArray(obs) && obs[0] != null ? obs[0] : NaN) / 10 ** Number(unit);
      if (isIsoDay(date) && rate >= RATE_MIN && rate <= RATE_MAX) points.push({ currency, date, rate });
    }
  }
  return points;
}

/** The latest rate on or before `day`, or null when there is none that is recent. */
function rateOn(points, currency, day) {
  const oldest = Date.parse(day) - RATE_MAX_AGE_DAYS * 864e5;
  let best = null;
  for (const p of points) {
    if (p.currency === currency && p.date <= day && Date.parse(p.date) >= oldest && (!best || p.date > best.date)) best = p;
  }
  return best ? best.rate : null;
}

/** The published NOK rates of `currencies` that days from firstDay to lastDay need. */
async function fetchExchangeRates(currencies, firstDay, lastDay) {
  const data = await fetchJson(buildRatesUrl(currencies, firstDay, lastDay), { headers: { Accept: 'application/json' } });
  return parseExchangeRates(data);
}

module.exports = { fetchPolicyRate, parseSdmxJson, buildUrl, buildRatesUrl, parseExchangeRates, rateOn, fetchExchangeRates, isIsoDay };
