import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { Script, runInNewContext } from 'node:vm';
import {
  bookmarkletSource, buildSkatteetatenBookmarklet, collectorSource, SKATTEETATEN_BOOKMARK_VERSION, SKATTEETATEN_IMPORT_HASH,
} from './bookmarklet';
import { decodeLinkPayload } from '../bookmarklet/link';
import { monthTotals, parseSkatteetatenExport, parseSkatteetatenLink, settlementsFrom } from './model';

// Fake endpoint answers in the shape Skatteetaten's pages get, with made-up figures.
const aMelding = {
  parter: { '111111111': { visningsnavn: 'FIRMA A AS' } },
  dokumenter: [
    {
      periode: '2025-06',
      leveranseIdentifikator: { norskIdentifikatorOppgaveGiver: '111111111' },
      inntekt: [
        { beloep: '40000.00', fordel: 'kontantytelse', loennsinntekt: { beskrivelse: 'fastloenn' } },
        { beloep: '12000.50', fordel: 'kontantytelse', loennsinntekt: { beskrivelse: 'feriepenger' } },
        { beloep: '-8000.00', fordel: 'kontantytelse', loennsinntekt: { beskrivelse: 'trekkILoennForFerie' } },
        { beloep: '700.00', fordel: 'naturalytelse', loennsinntekt: { beskrivelse: 'skattepliktigDelForsikringer' } },
      ],
      forskuddstrekk: [{ beloep: '-6000', beskrivelse: 'ordinaert' }],
    },
    // A document with no month is skipped, not a reason to refuse the file.
    { periode: null, inntekt: [{ beloep: '1.00', fordel: 'kontantytelse' }], forskuddstrekk: [] },
  ],
};
const answers: Record<string, unknown> = {
  'aorinnsyn/dataMedRevisjon?aar=2025': aMelding,
  'skattemelding-visning/fastsatt/2025?paaVegneAv=0': { beregnetSkatt: { beregnetSkatt: { grunnlag: '0', beloep: '5000' } } },
  // Newer years give the amount itself, not an object.
  'skattemelding-visning/fastsatt/2024?paaVegneAv=0': { beregnetSkatt: { beregnetSkatt: '4000' } },
  'mineskatteforhold/sider/skatt?paaVegneAv=0': {
    blokker: [{ blokknavn: 'skattekort', blokkdata: { inntektsaar: 2026 }, blokker: [
      { blokknavn: 'forskudd', blokkdata: { inntektsaar: 2026, data: { trekktype: 'prosent', hovedtrekk: '33' } } },
    ] }],
  },
  // The real answer's shape (2026-12): the year sits under `features`.
  'skattekort/config': { features: { inntekstaar: '2026' } },
  'skattekort/visningsdata/v2': { visningsdata: { beregnetSkatt: {
    totaltBeregnet: { beloep: 150000 }, trygdeavgiftAvLoennsinntekt: { grunnlag: 500000, beloep: 38500 },
  } } },
};
const get = (path: string) => Promise.resolve(answers[path] ?? null);

type Collect = (get: (path: string) => Promise<unknown>, today: string) => Promise<object>;
// Run collect.js as the bookmarklet does: plain source in a fresh context.
const collectSkatteetatenExport = runInNewContext(`${collectorSource}\ncollectSkatteetatenExport`, {}) as Collect;

describe('collectSkatteetatenExport', () => {
  it('builds a file the import reads', async () => {
    const data = await collectSkatteetatenExport(get, '2026-12-06');
    const exp = parseSkatteetatenExport(JSON.stringify(data));
    expect(exp.months).toEqual([{ period: '2025-06', employer: 'FIRMA A AS', gross: 44700.5, cash: 44000.5, withheld: 6000, base: 40000, holidayPaid: 12000.5 }]);
    expect(exp.assessments).toEqual([{ year: 2024, assessedTax: 4000 }, { year: 2025, assessedTax: 5000 }]);
    expect(exp.taxCard).toEqual({ kind: 'percent', pct: 33, year: 2026 });
    expect(exp.prognosis).toEqual({ year: 2026, income: 500000, tax: 150000 });
    expect(monthTotals(exp)).toHaveLength(1);
    expect(settlementsFrom(exp)).toEqual([{ year: 2025, income: 44700.5, withheld: 6000, assessedTax: 5000 }]);
  });

  it('gives the forecast the year of next year\'s card in December', async () => {
    const card2027 = {
      blokker: [{ blokknavn: 'skattekort', blokkdata: { inntektsaar: 2027 }, blokker: [
        { blokknavn: 'forskudd', blokkdata: { inntektsaar: 2027, data: { trekktype: 'tabell', hovedtrekk: '8160' } } },
      ] }],
    };
    const december: Record<string, unknown> = { ...answers, 'mineskatteforhold/sider/skatt?paaVegneAv=0': card2027 };
    const exp = parseSkatteetatenExport(JSON.stringify(await collectSkatteetatenExport((p) => Promise.resolve(december[p] ?? null), '2026-12-17')));
    expect(exp.taxCard).toEqual({ kind: 'table', table: '8160', year: 2027 });
    expect(exp.prognosis).toEqual({ year: 2027, income: 500000, tax: 150000 });
  });

  it('gives an empty but valid file when every endpoint fails', async () => {
    const exp = parseSkatteetatenExport(JSON.stringify(await collectSkatteetatenExport(() => Promise.resolve(null), '2026-12-06')));
    expect(exp).toMatchObject({ months: [], assessments: [], taxCard: null, prognosis: null });
  });
});

const MSG = { failed: 'FAILED', changed: 'CHANGED' };
const TARGET = 'https://h.example/salary';
const codeOf = (href: string) => {
  const prefix = 'javascript:';
  expect(href.slice(0, prefix.length)).toBe(prefix);
  return decodeURIComponent(href.slice(prefix.length));
};

describe('buildSkatteetatenBookmarklet', () => {
  it('is a javascript: URL whose code compiles and opens the Salary page', () => {
    const code = codeOf(buildSkatteetatenBookmarklet(TARGET, MSG));
    expect(() => new Script(code)).not.toThrow();
    expect(code).toContain(`"${TARGET}"+'#${SKATTEETATEN_IMPORT_HASH}'+d`);
    expect(code).toContain(`bv:${SKATTEETATEN_BOOKMARK_VERSION},src:'skatteetaten',exp`);
  });

  // Run the real bookmark against fake Skatteetaten answers. A path with no
  // answer gets 404, as a signed-out session or a year with no data would.
  let lastHref = '';
  const run = async (answers: Record<string, unknown>, hostname = 'skatt.skatteetaten.no') => {
    const alerts: string[] = [];
    const location = { hostname, href: '' };
    const fetch = (u: string) => {
      const body = answers[u.replace('/api/', '')];
      return Promise.resolve(body === undefined
        ? { ok: false, status: 404, headers: { get: (): string => 'text/html' } }
        : { ok: true, status: 200, headers: { get: (): string => 'application/json' }, json: () => Promise.resolve(body) });
    };
    const code = codeOf(buildSkatteetatenBookmarklet(TARGET, MSG));
    await runInNewContext(code, { location, fetch, alert: (m: string) => alerts.push(m), window: { open: () => null }, btoa, Date });
    const encoded = location.href.split(`#${SKATTEETATEN_IMPORT_HASH}`)[1];
    lastHref = location.href;
    return { alerts, link: encoded === undefined ? undefined : parseSkatteetatenLink(decodeLinkPayload(encoded)) };
  };

  it('sends the export in the link', async () => {
    const r = await run(answers);
    expect(r.alerts).toEqual([]);
    expect(r.link).toMatchObject({ bookmarkVersion: SKATTEETATEN_BOOKMARK_VERSION });
    const link = r.link as { exp: ReturnType<typeof parseSkatteetatenExport> };
    expect(link.exp.months).toHaveLength(1);
    expect(link.exp.taxCard).toEqual({ kind: 'percent', pct: 33, year: 2026 });
  });
  it('on another site goes to Min side when the new tab is blocked, with no alert', async () => {
    expect(await run(answers, 'www.skatteetaten.no')).toEqual({ alerts: [], link: undefined });
    expect(lastHref).toBe('https://skatt.skatteetaten.no/web/minside/');
  });
  it('fails (not changed) when nothing could be read', async () => {
    const r = await run({});
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]).toMatch(/^FAILED \(/);
    expect(r.link).toBeUndefined();
  });
  it.each([
    ['the a-melding has no dokumenter array', { ...answers, 'aorinnsyn/dataMedRevisjon?aar=2025': { items: [] } }],
    ['an income line has no amount', { ...answers, 'aorinnsyn/dataMedRevisjon?aar=2025': { ...aMelding, dokumenter: [{ ...aMelding.dokumenter[0], inntekt: [{ sum: '1' }] }] } }],
  ])('alerts the changed message when %s', async (_, a) => {
    expect(await run(a)).toEqual({ alerts: ['CHANGED'], link: undefined });
  });

  // If this fails, the bookmark's code changed (collect.js included): raise
  // SKATTEETATEN_BOOKMARK_VERSION and add the new fingerprint as a new line.
  // Never change an existing line (the test can't see that; review must):
  // bookmarks made before would get no warning.
  it('has a new version for every change to the bookmark code', () => {
    const FINGERPRINTS: Record<number, string> = {
      1: 'b481e584ec821cde',
      2: 'ff4662eff974fb13',
    };
    // One line per version from 1 up to the current one.
    expect(Object.keys(FINGERPRINTS).map(Number)).toEqual(Array.from({ length: SKATTEETATEN_BOOKMARK_VERSION }, (_, i) => i + 1));
    const href = buildSkatteetatenBookmarklet('https://h.example/salary', { failed: 'b', changed: 'c' });
    expect(createHash('sha256').update(href).digest('hex').slice(0, 16)).toBe(FINGERPRINTS[SKATTEETATEN_BOOKMARK_VERSION]);
  });
  it('still compiles when a browser or sync tool joins the lines of the bookmark', () => {
    const href = buildSkatteetatenBookmarklet('https://h.example/salary', { failed: 'b', changed: 'c' });
    const code = decodeURIComponent(href.slice('javascript:'.length));
    expect(() => new Script(code.replace(/\n/g, ''))).not.toThrow();
  });
});

describe('bookmarkletSource', () => {
  it('is console code that compiles', () => {
    expect(() => new Script(bookmarkletSource())).not.toThrow();
  });
});
