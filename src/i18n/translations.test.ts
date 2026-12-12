import { describe, expect, it } from 'vitest';
import { translations } from './translations';

/** Flatten a translations tree into `path -> value` for every leaf. */
function leaves(node: unknown, prefix = '', out = new Map<string, unknown>()): Map<string, unknown> {
  if (node && typeof node === 'object' && !Array.isArray(node)) {
    for (const [k, v] of Object.entries(node)) leaves(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out.set(prefix, node);
  }
  return out;
}

function placeholders(value: unknown): string[] {
  const all = typeof value === 'string' ? value.match(/\{[A-Za-z0-9_]+\}/g) ?? [] : [];
  return [...new Set(all)].sort();
}

const nb = leaves(translations.nb);
const en = leaves(translations.en);

describe('translations', () => {
  it('nb and en have the same keys', () => {
    expect([...en.keys()].filter(k => !nb.has(k))).toEqual([]);
    expect([...nb.keys()].filter(k => !en.has(k))).toEqual([]);
  });

  it('nb and en use the same {placeholders} in every string', () => {
    const mismatches: string[] = [];
    for (const [key, nbValue] of nb) {
      const a = placeholders(nbValue);
      const b = placeholders(en.get(key));
      if (a.join() !== b.join()) mismatches.push(`${key}: nb ${a.join(' ')} / en ${b.join(' ')}`);
    }
    expect(mismatches).toEqual([]);
  });
});
