import { describe, it, expect } from 'vitest';
import { provenanceOf, touchPaths, untouchPaths, pruneTouched, sanitizeTouched } from './provenance';

describe('provenanceOf', () => {
  it('is "default" when the value equals the default and the path is not touched', () => {
    expect(provenanceOf(5, 5)).toBe('default');
    expect(provenanceOf(5, 5, false)).toBe('default');
  });

  it('is "custom" when the user set the value, also to the default', () => {
    expect(provenanceOf(5, 5, true)).toBe('custom');
  });

  // Migration: data saved before the touched set (or edited through the MCP) has
  // no entries, and must read as it did before.
  it('reads a value that differs from its default as "custom" without a touched entry', () => {
    expect(provenanceOf(5, 4)).toBe('custom');
    expect(provenanceOf(5, 4, false)).toBe('custom');
  });
});

describe('touchPaths / untouchPaths', () => {
  it('stamps paths with the month and keeps the others', () => {
    expect(touchPaths({ a: '2026-01' }, ['b'], '2026-12')).toEqual({ a: '2026-01', b: '2026-12' });
    expect(touchPaths({ a: '2026-01' }, ['a'], '2026-12')).toEqual({ a: '2026-12' });
  });

  it('returns the same object when nothing changes', () => {
    const prev = { a: '2026-12' };
    expect(touchPaths(prev, ['a'], '2026-12')).toBe(prev);
    expect(untouchPaths(prev, ['b'])).toBe(prev);
  });

  it('removes paths', () => {
    expect(untouchPaths({ a: '2026-01', b: '2026-02' }, ['a'])).toEqual({ b: '2026-02' });
  });
});

describe('pruneTouched', () => {
  it('drops the paths of list items that are gone and keeps the rest', () => {
    const prev = {
      'debts.d1.balance': '2026-01', 'debts.d2.balance': '2026-01',
      'assets.savingsAccounts.s1.balance': '2026-01', 'assets.bsu': '2026-01', savingsTargetPercent: '2026-01',
    };
    expect(pruneTouched(prev, { debts: ['d1'], 'assets.savingsAccounts': [] })).toEqual({
      'debts.d1.balance': '2026-01', 'assets.bsu': '2026-01', savingsTargetPercent: '2026-01',
    });
  });

  it('returns the same object when every item still exists', () => {
    const prev = { 'debts.d1.balance': '2026-01' };
    expect(pruneTouched(prev, { debts: ['d1'], fixedExpenses: [] })).toBe(prev);
  });
});

describe('sanitizeTouched', () => {
  it('keeps only path → month entries', () => {
    expect(sanitizeTouched({ a: '2026-05', b: '2026-13', c: 3, '': '2026-01' })).toEqual({ a: '2026-05' });
  });

  it('rejects anything that is not an object', () => {
    for (const v of [null, [], 'x', 1, undefined]) expect(sanitizeTouched(v)).toBeNull();
  });
});
