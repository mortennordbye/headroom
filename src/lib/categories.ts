// Canonical transaction categories. This is the shared vocabulary the
// auto-categorizer (categorize.ts), the budget charts, and the category
// dashboard all speak. A row's `category` field holds one of these keys for
// auto/known rows; free-text legacy or custom labels are still tolerated
// downstream (rendered with a fallback colour + the raw string).
//
// Colours are concrete hex from the restrained "old-money" palette used across
// the budget charts (Recharts sets these as SVG attributes, which do not
// resolve CSS var()). The palette is deliberately small — identity is carried
// primarily by the icon + label, colour is a secondary accent. The icons live
// in src/components/categoryIcons.ts, so this file stays free of React.

export type CategoryKey =
  | 'groceries'
  | 'dining'
  | 'transport'
  | 'travel'
  | 'health'
  | 'personalcare'
  | 'entertainment'
  | 'shopping'
  | 'utilities'
  | 'subscriptions'
  | 'insurance'
  | 'housing'
  | 'transfers'
  | 'income'
  | 'other';

export interface CategoryMeta {
  key: CategoryKey;
  color: string;   // concrete hex from the chart palette
}

// Ordered for stable display (dashboards, legends). `other` last.
export const CATEGORIES: CategoryMeta[] = [
  { key: 'groceries',     color: '#1F5A42' }, // forest
  { key: 'dining',        color: '#B5533A' }, // rust
  { key: 'transport',     color: '#5B7280' }, // slate
  { key: 'travel',        color: '#8FA3B0' }, // light slate
  { key: 'health',        color: '#3F7373' }, // teal
  { key: 'personalcare',  color: '#5E9A9A' }, // teal-light
  { key: 'entertainment', color: '#7FCBA0' }, // forest-light
  { key: 'shopping',      color: '#D4745A' }, // rust-light
  { key: 'utilities',     color: '#C9A24A' }, // brass
  { key: 'subscriptions', color: '#9CC4C4' }, // pale teal
  { key: 'insurance',     color: '#B8B49C' }, // sand
  { key: 'housing',       color: '#3E8A67' }, // mid forest
  { key: 'transfers',     color: '#5F6555' }, // text-dim
  { key: 'income',        color: '#7FCBA0' }, // forest-light
  { key: 'other',         color: '#5F6555' }, // text-dim
];

const BY_KEY = new Map(CATEGORIES.map((c) => [c.key, c]));

export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);

export function isCategoryKey(value: string | undefined): value is CategoryKey {
  return value != null && BY_KEY.has(value as CategoryKey);
}

/** Metadata for a canonical key, or undefined for legacy/custom free-text. */
export function categoryMeta(key: string | undefined): CategoryMeta | undefined {
  return key == null ? undefined : BY_KEY.get(key as CategoryKey);
}
