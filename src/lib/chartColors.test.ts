/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHART } from './chartColors';

// CHART holds literal copies of the theme tokens because SVG attributes can't
// resolve var(--…). This fails when a token in index.css is retuned and the
// mirror isn't.
const css = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8');

// Top-level :root only — the print override further down is indented.
function rootTokens(source: string): Record<string, string> {
  const block = source.match(/^:root\s*\{([\s\S]*?)^\}/m);
  if (!block) throw new Error('no top-level :root block in index.css');
  const body = block[1].replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[name] = value.trim();
  }
  return tokens;
}

const tokens = rootTokens(css);

function resolve(name: string): string | undefined {
  const value = tokens[name];
  const alias = value?.match(/^var\((--[\w-]+)\)$/);
  return alias ? tokens[alias[1]] : value;
}

const MIRRORS: [keyof typeof CHART, string][] = [
  ['forest', '--forest'],
  ['forestLight', '--forest-light'],
  ['teal', '--teal'],
  ['slate', '--slate'],
  ['rust', '--rust'],
  ['rustLight', '--rust-light'],
  ['brass', '--brass'],
  ['text1', '--text'],
  ['textDim', '--text-dim'],
  ['other', '--chart-6'],
  ['textSoft', '--text-soft'],
  ['bgCard', '--bg-2'],
  ['bg3', '--bg-3'],
  ['rule', '--rule'],
  ['surface2', '--surface-2'],
];

describe('CHART mirrors the CSS tokens', () => {
  it('resolves one level of var() aliasing', () => {
    expect(resolve('--text-1')).toBe(tokens['--text']);
  });

  it.each(MIRRORS)('CHART.%s matches %s', (key, token) => {
    const value = resolve(token);
    expect(value, `${token} not found in :root`).toBeDefined();
    expect(CHART[key].toLowerCase()).toBe(value!.toLowerCase());
  });
});

/** WCAG contrast ratio of two hex colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('text colours are readable (WCAG AA, 4.5:1)', () => {
  const texts = ['--text-1', '--text-2', '--text-3', '--positive', '--negative', '--warning', '--accent', '--violet'];
  const surfaces = ['--bg-page', '--bg-card', '--bg-raised', '--bg-elev'];
  it.each(texts)('%s on every surface', (text) => {
    for (const surface of surfaces) {
      expect(contrast(resolve(text)!, resolve(surface)!), surface).toBeGreaterThanOrEqual(4.5);
    }
  });
});
