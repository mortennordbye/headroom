/*
 * The «Headroom: Skatteetaten» code. It runs on skatt.skatteetaten.no in
 * the user's own signed-in browser and calls the JSON endpoints the Min skatt
 * pages use. The bookmark sends the result to Headroom in the link; the console
 * code (the «Fil» tab) downloads it as one small file. Format: model.ts.
 *
 * Plain JavaScript on purpose: bookmarklet.ts imports this file as raw text
 * (`?raw`), so no build step rewrites it. Keep it to the functions below, with
 * no imports and no outer variables. Use only block comments: the bookmark
 * strips this header, and a line comment would break the code if a browser or
 * sync tool ever joined its lines.
 */

/** GET /api/<path> on skatt.skatteetaten.no as JSON, or null when it fails or is not JSON. */
async function skatteetatenGet(path) {
  try {
    const res = await fetch('/api/' + path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

/**
 * Read everything into the export. `ok(cond)` is the bookmark's shape check: it
 * throws when an endpoint answered with JSON that no longer has the shape read
 * here, so the user hears that Skatteetaten changed instead of getting wrong
 * figures. The console code passes none.
 */
async function collectSkatteetatenExport(get, today, ok = () => {}) {
  const r2 = (n) => Math.round(n * 100) / 100;
  const num = (v) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
    return Number.isFinite(n) ? n : 0;
  };
  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const obj = (v) => (v && typeof v === 'object' ? v : {});
  const arr = (v) => (Array.isArray(v) ? v : []);
  const thisYear = Number(today.slice(0, 4));

  const months = [];
  const assessments = [];
  for (let year = thisYear - 8; year <= thisYear; year++) {
    const answer = await get('aorinnsyn/dataMedRevisjon?aar=' + year);
    if (answer !== null) ok(answer && typeof answer === 'object' && Array.isArray(answer.dokumenter));
    const a = obj(answer);
    const parter = obj(a.parter);
    for (const d of arr(a.dokumenter)) {
      const doc = obj(d);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(str(doc.periode))) continue;
      let gross = 0;
      let cash = 0;
      let base = 0;
      let holidayPaid = 0;
      let withheld = 0;
      for (const i of arr(doc.inntekt)) {
        const b = obj(i).beloep;
        ok(typeof b === 'number' || (typeof b === 'string' && b.trim() !== '' && Number.isFinite(Number(b))));
        const amount = num(b);
        gross += amount;
        if (obj(i).fordel === 'kontantytelse') cash += amount;
        const typed = Object.values(obj(i)).map(obj).find((v) => typeof v.beskrivelse === 'string');
        const kind = typed ? typed.beskrivelse : '';
        if (kind === 'fastloenn') base += amount;
        if (kind === 'feriepenger') holidayPaid += amount;
      }
      for (const t of arr(doc.forskuddstrekk)) withheld -= num(obj(t).beloep);
      const org = str(obj(doc.leveranseIdentifikator).norskIdentifikatorOppgaveGiver);
      months.push({
        period: str(doc.periode),
        employer: str(obj(parter[org]).visningsnavn),
        gross: r2(gross), cash: r2(cash), withheld: r2(withheld), base: r2(base), holidayPaid: r2(holidayPaid),
      });
    }
    if (year < thisYear) {
      const fastsatt = obj(await get('skattemelding-visning/fastsatt/' + year + '?paaVegneAv=0'));
      /* Older years give { grunnlag, beloep }, newer ones the amount itself. */
      const raw = obj(fastsatt.beregnetSkatt).beregnetSkatt;
      const amount = raw && typeof raw === 'object' ? raw.beloep : raw;
      if (str(amount) !== '') assessments.push({ year, assessedTax: num(amount) });
    }
  }

  /* The skattekort: the «forskudd» block of the Min skatt page. */
  let taxCard = null;
  const walk = (blocks, year) => {
    for (const b of arr(blocks)) {
      const block = obj(b);
      const data = obj(block.blokkdata);
      const y = data.inntektsaar != null ? data.inntektsaar : year;
      if (block.blokknavn === 'forskudd' && !taxCard) {
        const d = obj(data.data);
        if (num(y) >= 2000 && str(d.trekktype) && str(d.hovedtrekk)) taxCard = { year: num(y), kind: str(d.trekktype), value: str(d.hovedtrekk) };
      }
      walk(block.blokker, y);
    }
  };
  walk(obj(await get('mineskatteforhold/sider/skatt?paaVegneAv=0')).blokker, null);

  /* Skatteetaten's forecast behind the card. */
  let prognosis = null;
  /* The year sits under «features» (seen 2026-12, spelt «inntekstaar»). It
     stays at this year after next year's card is out in December, while the
     forecast is already next year's: then the card's year is the right one. */
  const config = obj(obj(await get('skattekort/config')).features);
  const beregnet = obj(obj(obj(await get('skattekort/visningsdata/v2')).visningsdata).beregnetSkatt);
  const pYear = Math.max(num(config.inntekstaar != null ? config.inntekstaar : config.inntektsaar), taxCard ? taxCard.year : 0);
  if (pYear && beregnet.totaltBeregnet) {
    prognosis = { year: pYear, income: num(obj(beregnet.trygdeavgiftAvLoennsinntekt).grunnlag), tax: num(obj(beregnet.totaltBeregnet).beloep) };
  }

  return { format: 'headroom-skatteetaten', version: 1, fetchedAt: today, months, assessments, taxCard, prognosis };
}

function runSkatteetatenBookmarklet(collect) {
  if (location.hostname !== 'skatt.skatteetaten.no') {
    alert('Headroom: åpne skatteetaten.no, logg inn og gå til Min side. Klikk bokmerket der.');
    return;
  }
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });
  collect(skatteetatenGet, today).then((data) => {
    if (!data.months.length) {
      alert('Headroom: fant ingen inntekt. Er du logget inn? Gå til Min side og prøv igjen.');
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = 'skatteetaten-' + today + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, (e) => alert('Headroom: ' + String(e && e.message ? e.message : e)));
}
