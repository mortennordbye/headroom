#!/usr/bin/env node
// Adds a new income year's withholding constants from Skatteetaten's published
// trekkrutine (github.com/Skatteetaten/trekktabell: Konstanter.java for the
// rates, Trekkrutine.java for the holiday-pay share) to TREKK_PARAMS in
// src/lib/forskuddstrekk.ts. TAX_PARAMS, PENSION_TAX_PARAMS and
// WEALTH_TAX_PARAMS in src/lib/norwegianTax.ts stay manual: they need figures
// the trekkrutine does not have.
//
//   node scripts/trekk/update-trekk-year.mjs <year>
//
// Exit 0 with "not-published" when Skatteetaten hasn't released the year yet,
// "up-to-date" when the year is already in TREKK_PARAMS, "updated" after
// editing. Exits non-zero when the Java no longer matches what the port
// assumes (an unknown constant, a sixth bracket, another holiday-pay setup),
// so a human looks at it. Writes `status` and `zip_url` to $GITHUB_OUTPUT when set.
//
// The edit is checked afterwards by src/lib/forskuddstrekk.file.test.ts against
// the year's full "trekktabeller i tekstformat" file.

import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const year = Number(process.argv[2]);
if (!Number.isInteger(year) || year < 2026 || year > 2100) {
  console.error('usage: update-trekk-year.mjs <year>');
  process.exit(2);
}

const output = (key, value) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
};
const done = (status) => { console.log(status); output('status', status); process.exit(0); };

const TREKK_FILE = 'src/lib/forskuddstrekk.ts';

const trekkSrc = readFileSync(TREKK_FILE, 'utf8');
if (new RegExp(`\\n  ${year}: \\{`).test(blockOf(trekkSrc, 'export const TREKK_PARAMS'))) done('up-to-date');

const BASE = `https://raw.githubusercontent.com/Skatteetaten/trekktabell/master/src/main/java/no/skatteetaten/fastsetting/formueinntekt/forskudd/trekkrutine${year}`;
const res = await fetch(`${BASE}/Konstanter.java`);
if (res.status === 404) done('not-published');
if (!res.ok) throw new Error(`Konstanter.java: HTTP ${res.status}`);
const java = await res.text();

// `NAME = 121_155L` (kroner) and `NAME = prosent(1.7)` (percent) entries.
const k = {};
for (const m of java.matchAll(/\b([A-Z][A-Z0-9_]*)\s*=\s*(?:prosent\(\s*(\d+(?:\.\d+)?)\s*\)|(\d[\d_]*)L?\b)/g)) {
  k[m[1]] = Number((m[2] ?? m[3]).replaceAll('_', ''));
}
// Every constant the port knows. A new one (a lønnsfradrag, a sixth bracket, a
// split kommune/felles rate) means the calculation changed, so stop.
const KNOWN = [
  'PERSONFRADRAG', 'PERSONFRADRAG_FINNMARK',
  'TRINN1', 'TRINN2', 'TRINN3', 'TRINN4', 'TRINN5',
  'PROSENT_TRINN1', 'PROSENT_TRINN2', 'PROSENT_TRINN3', 'PROSENT_TRINN4', 'PROSENT_TRINN5',
  'AVG_FRI_TRYGDEAVGIFT', 'TRYGDE_PROSENT', 'LAV_TRYGDEAVG_PROSENT', 'HOY_TRYGDEAVG_PROSENT',
  'MAX_STFRADRAG', 'STFRADRAG_PROSENT', 'MAX_ANV_MINSTE_FRADRAG', 'ANV_MINSTE_FRAD_PROSENT',
  'MAX_MINSTE_FRADRAG', 'MINSTE_FRAD_PROSENT', 'MAX_SJO_FRADRAG', 'SJO_PROSENT',
  'SKATT_ALMINNELIG_INNTEKT_VANLIG', 'SKATT_ALMINNELIG_INNTEKT_TILTAKSSONE',
];
const declared = [...java.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
const unknown = declared.filter((name) => !KNOWN.includes(name));
if (unknown.length) throw new Error(`Konstanter.java ${year}: unknown constants ${unknown.join(', ')}; the trekkrutine changed shape`);
const need = (name) => {
  if (!Number.isFinite(k[name])) throw new Error(`Konstanter.java ${year}: ${name} missing; the trekkrutine changed shape`);
  return k[name];
};

// Period factors, as TrekkperiodeBeregner computes them: 260 weekdays a year, a
// month of holiday days, and the year's holiday-pay share for ordinary tables.
// The port assumes that setup (the special tables then annualise by the payout
// count and share the ordinary tables' trekk-payout count).
const rutine = await fetch(`${BASE}/Trekkrutine.java`);
if (!rutine.ok) throw new Error(`Trekkrutine.java: HTTP ${rutine.status}`);
const share = (await rutine.text()).match(/new FeriepengeInnstillinger\(\s*Ukedager\.maaneder\(1\)\.ukedager\(\)\s*,\s*(\d+(?:\.\d+)?)\s*\)/)?.[1];
if (!share) throw new Error(`Trekkrutine.java ${year}: holiday-pay setup changed`);
const round3 = (v) => Math.round(v * 1000) / 1000;
const YEAR_DAYS = 260;
const MONTH_DAYS = YEAR_DAYS / 12;
const trekkDays = YEAR_DAYS - MONTH_DAYS;
const periodFactors = (days) => ({
  inntekt: round3((trekkDays / days) * (1 + Number(share))),
  trekkPayouts: round3((trekkDays - MONTH_DAYS / 2) / days),
});

const n = (v) => {
  if (!Number.isInteger(v)) return String(v);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '_');
};
const trinn = [1, 2, 3, 4, 5].map((i) => ({ from: need(`TRINN${i}`), pct: need(`PROSENT_TRINN${i}`) }));
const periods = { month: periodFactors(MONTH_DAYS), "'14d'": periodFactors(10), week: periodFactors(5) };

const trekkEntry = `  // Skatteetaten trekkrutine${year} (Konstanter.java, Trekkrutine.java), added by scripts/trekk/update-trekk-year.mjs.
  ${year}: {
    personfradrag: ${n(need('PERSONFRADRAG'))},
    personfradragFinnmark: ${n(need('PERSONFRADRAG_FINNMARK'))},
    trinn: [
${trinn.map((t) => `      { from: ${n(t.from)}, ratePct: ${t.pct} },`).join('\n')}
    ],
    trygdeFree: ${n(need('AVG_FRI_TRYGDEAVGIFT'))},
    trygdeOpptrappingPct: ${need('TRYGDE_PROSENT')},
    trygdeHighPct: ${need('HOY_TRYGDEAVG_PROSENT')},
    trygdeLowPct: ${need('LAV_TRYGDEAVG_PROSENT')},
    minstefradragPct: ${need('ANV_MINSTE_FRAD_PROSENT')},
    minstefradragMax: ${n(need('MAX_ANV_MINSTE_FRADRAG'))},
    sjoMinstefradragPct: ${need('MINSTE_FRAD_PROSENT')},
    sjoMinstefradragMax: ${n(need('MAX_MINSTE_FRADRAG'))},
    standardfradragPct: ${need('STFRADRAG_PROSENT')},
    standardfradragMax: ${n(need('MAX_STFRADRAG'))},
    sjofradragPct: ${need('SJO_PROSENT')},
    sjofradragMax: ${n(need('MAX_SJO_FRADRAG'))},
    kommunePct: 0,
    fellesPct: ${need('SKATT_ALMINNELIG_INNTEKT_VANLIG')},
    fellesFinnmarkPct: ${need('SKATT_ALMINNELIG_INNTEKT_TILTAKSSONE')},
    periods: {
${Object.entries(periods).map(([p, f]) => `      ${p}: { inntekt: ${f.inntekt}, trekkPayouts: ${f.trekkPayouts} },`).join('\n')}
    },
  },
`;
writeFileSync(TREKK_FILE, insertInto(trekkSrc, 'export const TREKK_PARAMS', trekkEntry));

// The year's full table file, for the verification test.
const page = await (await fetch(`https://www.skatteetaten.no/satser/trekktabeller-i-tekstformat/?year=${year}`)).text();
const zip = page.match(/href="([^"]+\.zip)"/i)?.[1];
output('zip_url', zip ? new URL(zip, 'https://www.skatteetaten.no').href : '');
done('updated');

// The `{ … }` object literal that follows `declaration` (up to its closing `};`).
function blockOf(src, declaration) {
  const start = src.indexOf(declaration);
  if (start < 0) throw new Error(`${declaration} not found`);
  const end = src.indexOf('\n};\n', start);
  if (end < 0) throw new Error(`end of ${declaration} not found`);
  return src.slice(start, end);
}

function insertInto(src, declaration, entry) {
  const start = src.indexOf(declaration);
  const end = src.indexOf('\n};\n', start);
  return `${src.slice(0, end + 1)}${entry}${src.slice(end + 1)}`;
}
