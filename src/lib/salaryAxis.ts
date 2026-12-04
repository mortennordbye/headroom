/**
 * A horizontal salary axis around a few salaries (yours, a target, market
 * figures, the model's fair salary and ceiling). Shared by the company page's
 * top card and "Your pay next to what you bring in".
 */

export interface SalaryAxis {
  lo: number;
  hi: number;
  step: number;
  ticks: number[];
  /** A value's place on the axis, % from the left, clamped to the ends. */
  x: (v: number) => number;
}

/** Round tick step for a salary axis span: at most 5 intervals. */
function tickStep(span: number): number {
  return [50_000, 100_000, 200_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000].find((s) => span / s <= 5) ?? 10_000_000;
}

/**
 * The axis for the salaries above 0: padded by a quarter of their spread (at
 * least 100 000 kr) on each side, with ends on a round step. Without any it
 * runs from 0 to 1 million.
 */
export function salaryAxis(values: ReadonlyArray<number | null | undefined>): SalaryAxis {
  const vs = values.filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  let lo = 0;
  let hi = 1_000_000;
  let step = tickStep(hi);
  if (vs.length) {
    const min = Math.min(...vs);
    const max = Math.max(...vs);
    const pad = Math.max(100_000, (max - min) * 0.25);
    step = tickStep(max - min + 2 * pad);
    lo = Math.max(0, Math.floor((min - pad) / step) * step);
    hi = Math.ceil((max + pad) / step) * step;
  }
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  const x = (v: number) => (hi > lo ? (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * 100 : 0);
  return { lo, hi, step, ticks, x };
}
