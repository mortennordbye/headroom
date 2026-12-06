// The «Headroom: hent skattedata» bookmarklet's code. It runs on
// skatt.skatteetaten.no in the user's own signed-in browser, calls the JSON
// endpoints the Min skatt pages use, and downloads one small file for the
// import window (format: model.ts).
//
// Plain JavaScript on purpose: bookmarklet.ts imports this file as raw text
// (`?raw`), so no build step rewrites it. Keep it to the two functions below,
// with no imports and no outer variables.

async function collectSkatteetatenExport(get, today) {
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
    const a = obj(await get('aorinnsyn/dataMedRevisjon?aar=' + year));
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
        const amount = num(obj(i).beloep);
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
      // Older years give { grunnlag, beloep }, newer ones the amount itself.
      const raw = obj(fastsatt.beregnetSkatt).beregnetSkatt;
      const amount = raw && typeof raw === 'object' ? raw.beloep : raw;
      if (str(amount) !== '') assessments.push({ year, assessedTax: num(amount) });
    }
  }

  // The skattekort: the «forskudd» block of the Min skatt page.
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

  // Skatteetaten's forecast behind the card.
  let prognosis = null;
  const config = obj(await get('skattekort/config'));
  const beregnet = obj(obj(obj(await get('skattekort/visningsdata/v2')).visningsdata).beregnetSkatt);
  const pYear = num(config.inntekstaar != null ? config.inntekstaar : config.inntektsaar);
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
  const get = async (path) => {
    try {
      const res = await fetch('/api/' + path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return null;
      return await res.json();
    } catch (e) {
      return null;
    }
  };
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });
  collect(get, today).then((data) => {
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
