import { describe, it, expect } from 'vitest';
import { Script, runInNewContext } from 'node:vm';
import { bookmarkletHref, collectorSource } from './bookmarklet';
import { monthTotals, parseSkatteetatenExport, settlementsFrom } from './model';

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
  'skattekort/config': { inntekstaar: '2026' },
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

  it('gives an empty but valid file when every endpoint fails', async () => {
    const exp = parseSkatteetatenExport(JSON.stringify(await collectSkatteetatenExport(() => Promise.resolve(null), '2026-12-06')));
    expect(exp).toMatchObject({ months: [], assessments: [], taxCard: null, prognosis: null });
  });
});

describe('bookmarkletHref', () => {
  it('is a javascript: URL whose body compiles', () => {
    const href = bookmarkletHref();
    expect(href.startsWith('javascript:')).toBe(true);
    expect(() => new Script(decodeURIComponent(href.slice('javascript:'.length)))).not.toThrow();
  });
});
