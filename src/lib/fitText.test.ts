import { describe, it, expect } from 'vitest';
import { fitFontScale, fitMeasured, MIN_FIT_SCALE } from './fitText';

describe('fitFontScale', () => {
  it('leaves text that already fits alone', () => {
    expect(fitFontScale(200, 120)).toBe(1);
    expect(fitFontScale(200, 200)).toBe(1);
  });

  it('shrinks text that overflows to the ratio that fits', () => {
    expect(fitFontScale(150, 200)).toBe(0.75);
    expect(fitFontScale(100, 200, 0.2)).toBe(0.5);
  });

  it('rounds down so rounding can never leave the text too wide', () => {
    // 100/300 = 0.3333… — rounding up would still overflow by a hair.
    const scale = fitFontScale(100, 300, 0);
    expect(scale).toBe(0.333);
    expect(scale * 300).toBeLessThanOrEqual(100);
  });

  it('never shrinks past the readability floor', () => {
    expect(fitFontScale(10, 1000)).toBe(MIN_FIT_SCALE);
    expect(fitFontScale(10, 1000, 0.5)).toBe(0.5);
  });

  it('returns 1 for an unmeasurable box (hidden, or not yet laid out)', () => {
    expect(fitFontScale(0, 200)).toBe(1);
    expect(fitFontScale(200, 0)).toBe(1);
    expect(fitFontScale(NaN, 200)).toBe(1);
    expect(fitFontScale(200, NaN)).toBe(1);
    expect(fitFontScale(-50, 200)).toBe(1);
  });
});

describe('fitMeasured', () => {
  const applied: number[] = [];
  const measure = (widthAt: (scale: number) => number) => (scale: number) => { applied.push(scale); return widthAt(scale); };

  it('takes one step when the width follows the font size', () => {
    applied.length = 0;
    expect(fitMeasured(150, measure((s) => 200 * s))).toBe(0.75);
    expect(applied).toEqual([1, 0.75]);
  });

  it('goes on until it fits when the browser rounds each glyph to whole pixels', () => {
    // 15 glyphs of 0.6em at 18px: 165px wide, and still 105px at 60.6 %.
    const hinted = (s: number) => 15 * Math.round(18 * 0.6 * s);
    applied.length = 0;
    const scale = fitMeasured(100, measure(hinted), 0.55);
    expect(hinted(100 / 165)).toBeGreaterThan(100);
    expect(hinted(scale)).toBeLessThanOrEqual(100);
    expect(applied.at(-1)).toBe(scale);
  });

  it('leaves text that fits, and stops at the floor', () => {
    expect(fitMeasured(200, () => 120)).toBe(1);
    expect(fitMeasured(10, (s) => 1000 * s)).toBe(MIN_FIT_SCALE);
    expect(fitMeasured(0, () => 120)).toBe(1);
  });
});
