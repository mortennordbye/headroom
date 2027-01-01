// The shared chart tooltip: whole kroner, unless the chart asks for another format.
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../context/FinanceContext', () => ({
  useFinance: () => ({ formatCurrency: (v: number) => `${v.toFixed(2)} kr`, formatCurrencyShort: (v: number) => `${v.toFixed(0)} kr` }),
}));
const { default: ChartTooltip } = await import('./ChartTooltip');

describe('ChartTooltip', () => {
  const payload = [{ name: 'Lønn', value: 451.25 }];
  it('shows whole kroner by default', () => {
    const html = renderToStaticMarkup(<ChartTooltip active payload={payload} />);
    expect(html).toContain('451 kr');
    expect(html).not.toContain('451.25');
  });
  it('uses the chart\'s own format when it gives one', () => {
    expect(renderToStaticMarkup(<ChartTooltip active payload={payload} valueFormatter={(v) => `${v} kr/t`} />)).toContain('451.25 kr/t');
  });
});
