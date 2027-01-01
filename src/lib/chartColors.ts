// Concrete hex mirrors of the CSS theme tokens in src/index.css. Recharts (and
// raw SVG) set colours as SVG attributes, which do NOT resolve `var(--…)`, so
// charts must use literal values. Keep these in sync with src/index.css.
export const CHART = {
  forest: '#1F5A42',       // --forest
  forestLight: '#7FCBA0',  // --forest-light / --positive
  teal: '#3F7373',         // --teal
  slate: '#5B7280',        // --slate
  rust: '#B5533A',         // --rust (fills and lines)
  rustLight: '#D4745A',    // --rust-light / --negative (text)
  brass: '#C9A24A',        // --brass / --warning
  text1: '#ECE7D8',        // --text / --text-1
  textDim: '#868C7B',      // --text-dim / --text-3 (text and thin lines)
  other: '#767C6B',        // --chart-6 (the "Annet" fill)
  textSoft: '#9A9C8C',     // --text-soft / --text-2
  bgCard: '#141712',       // --bg-2 / --bg-card
  bg3: '#191D16',          // --bg-3
  rule: '#262A20',         // --rule / --border
  grid: 'rgba(236,231,216,0.06)',
  track: 'rgba(236,231,216,0.05)',
  surface2: 'rgba(255,255,255,0.03)', // --surface-2 (tooltip cursor fill; SVG can't resolve var())
} as const;

// Text on a solid bar segment: white on the dark hues, the page colour on the light ones.
const DARK_FILLS = new Set(['var(--teal)', 'var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)']);
export const textOnFill = (fill: string) => (DARK_FILLS.has(fill) ? 'var(--on-fill)' : 'var(--bg)');

// One colour per kind of asset, the same in every chart (the CSS side is
// --chart-1..6 on the Dashboard and the projection legend on Assets).
export const ASSET_CHART = {
  stocks: CHART.forest,
  house: CHART.teal,
  cash: CHART.slate,
  crypto: CHART.rust,
  companies: CHART.brass,
  pension: CHART.forestLight,
} as const;

// Categorical series colour order (matches the 4 category hues + accents).
export const SERIES = [CHART.teal, CHART.forest, CHART.slate, CHART.forestLight, CHART.brass, CHART.rust];

// Shared Recharts prop blocks — the one axis/grid treatment every chart uses.
// Spread them (`<XAxis {...AXIS_PROPS} …>`, `<YAxis {...AXIS_PROPS_Y} …>`,
// `<CartesianGrid {...GRID_PROPS} …>`); per-chart extras (width, tickFormatter,
// vertical, domain) stay as ordinary props after the spread. Deliberate
// exceptions (emphasised year axes, category labels) keep their own tick.
export const AXIS_PROPS = {
  tick: { fontSize: 11, fill: CHART.textSoft },
  axisLine: false,
  tickLine: false,
} as const;
export const AXIS_PROPS_Y = {
  tick: { fontSize: 10, fill: CHART.textDim },
  axisLine: false,
  tickLine: false,
} as const;
export const GRID_PROPS = {
  strokeDasharray: '3 3',
  stroke: CHART.grid,
} as const;
