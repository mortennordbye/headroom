// The «Headroom: hent skattedata» bookmarklet. It runs on skatt.skatteetaten.no
// in the user's own signed-in browser, calls the JSON endpoints the Min skatt
// pages use, and downloads one small file for the import window
// (format: model.ts). Nothing leaves the browser but that download; Headroom's
// server never talks to Skatteetaten and never sees the session.
//
// These endpoints are Skatteetaten's internal ones, not a public API, so they
// can change. The collector reads them defensively and the import refuses a
// file that does not parse (parseSkatteetatenExport).
//
// `collectSkatteetatenExport` is the bookmarklet's body. It must stay
// self-contained (no imports, no outer variables): the link is built from its
// source text with Function.prototype.toString.

/** `get('aorinnsyn/…')` → parsed JSON, or null when the endpoint gives nothing usable. */
export type SkatteetatenGet = (path: string) => Promise<unknown>;

export async function collectSkatteetatenExport(get: SkatteetatenGet, today: string): Promise<object> {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const num = (v: unknown) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
    return Number.isFinite(n) ? n : 0;
  };
  const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const thisYear = Number(today.slice(0, 4));

  const months: object[] = [];
  const assessments: object[] = [];
  for (let year = thisYear - 8; year <= thisYear; year++) {
    const a = obj(await get(`aorinnsyn/dataMedRevisjon?aar=${year}`));
    const parter = obj(a.parter);
    for (const d of Array.isArray(a.dokumenter) ? a.dokumenter : []) {
      const doc = obj(d);
      let gross = 0;
      let base = 0;
      let holidayPaid = 0;
      let withheld = 0;
      for (const i of Array.isArray(doc.inntekt) ? doc.inntekt : []) {
        const amount = num(obj(i).beloep);
        gross += amount;
        const kind = Object.values(obj(i)).map(obj).find((v) => typeof v.beskrivelse === 'string')?.beskrivelse;
        if (kind === 'fastloenn') base += amount;
        if (kind === 'feriepenger') holidayPaid += amount;
      }
      for (const t of Array.isArray(doc.forskuddstrekk) ? doc.forskuddstrekk : []) withheld -= num(obj(t).beloep);
      const org = str(obj(doc.leveranseIdentifikator).norskIdentifikatorOppgaveGiver);
      months.push({
        period: str(doc.periode),
        employer: str(obj(parter[org]).visningsnavn),
        gross: r2(gross), withheld: r2(withheld), base: r2(base), holidayPaid: r2(holidayPaid),
      });
    }
    if (year < thisYear) {
      const beregnet = obj(obj(obj(await get(`skattemelding-visning/fastsatt/${year}?paaVegneAv=0`)).beregnetSkatt).beregnetSkatt);
      if (beregnet.beloep != null && beregnet.beloep !== '') assessments.push({ year, assessedTax: num(beregnet.beloep) });
    }
  }

  // The skattekort: the «forskudd» block of the Min skatt page.
  let taxCard: object | null = null;
  const walk = (blocks: unknown, year: unknown): void => {
    for (const b of Array.isArray(blocks) ? blocks : []) {
      const block = obj(b);
      const data = obj(block.blokkdata);
      const y = data.inntektsaar ?? year;
      if (block.blokknavn === 'forskudd' && !taxCard) {
        const d = obj(data.data);
        if (str(d.trekktype) && str(d.hovedtrekk)) taxCard = { year: num(y), kind: str(d.trekktype), value: str(d.hovedtrekk) };
      }
      walk(block.blokker, y);
    }
  };
  walk(obj(await get('mineskatteforhold/sider/skatt?paaVegneAv=0')).blokker, null);

  // Skatteetaten's forecast behind the card.
  let prognosis: object | null = null;
  const config = obj(await get('skattekort/config'));
  const beregnet = obj(obj(obj(await get('skattekort/visningsdata/v2')).visningsdata).beregnetSkatt);
  const pYear = num(config.inntekstaar ?? config.inntektsaar);
  if (pYear && beregnet.totaltBeregnet) {
    prognosis = { year: pYear, income: num(obj(beregnet.trygdeavgiftAvLoennsinntekt).grunnlag), tax: num(obj(beregnet.totaltBeregnet).beloep) };
  }

  return { format: 'headroom-skatteetaten', version: 1, fetchedAt: today, months, assessments, taxCard, prognosis };
}

/** The bookmarklet's runner: checks the site, fetches, downloads the file. */
function runner(collect: (get: SkatteetatenGet, today: string) => Promise<object>): void {
  if (location.hostname !== 'skatt.skatteetaten.no') {
    alert('Headroom: åpne skatteetaten.no, logg inn og gå til Min side. Klikk bokmerket der.');
    return;
  }
  const get = async (path: string) => {
    try {
      const res = await fetch(`/api/${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
      return (await res.json()) as unknown;
    } catch {
      return null;
    }
  };
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });
  collect(get, today).then((data) => {
    if (!(data as { months: unknown[] }).months.length) {
      alert('Headroom: fant ingen inntekt. Er du logget inn? Gå til Min side og prøv igjen.');
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = `skatteetaten-${today}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, (e) => alert(`Headroom: ${String((e as Error)?.message ?? e)}`));
}

/** The `javascript:` URL for the bookmark. Browsers URL-decode it, so the code is encoded. */
export function bookmarkletHref(): string {
  return `javascript:${encodeURIComponent(`void((${runner.toString()})(${collectSkatteetatenExport.toString()}))`)}`;
}
