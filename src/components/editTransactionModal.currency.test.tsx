import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { translations } from '../i18n/translations';
import type { DailyTransaction } from '../context/FinanceContext';

const ctx = {
  t: translations.nb, lang: 'nb', fixedExpenses: [], dailyTransactions: [], transferRules: [], outlayRules: [], internalTransferIds: new Set<string>(),
  savings: [], assets: {}, accountLabels: {},
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
vi.mock('./ui/ModalShell', () => ({ ModalShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const { default: EditTransactionModal } = await import('./EditTransactionModal');
const html = (o: Partial<DailyTransaction>) => renderToStaticMarkup(
  <EditTransactionModal tx={{ id: 'eb-1', date: '2026-12-09', description: 'Hotel', amount: 13281.25, ...o }} onClose={() => {}} />,
).replace(/\s/g, ' ');

describe('the details of a payment in another currency', () => {
  it('shows what the bank sent', () => {
    expect(html({ originalAmount: 1250, originalCurrency: 'EUR' })).toContain('Banken oppga 1 250,00 EUR.');
  });

  it('shows nothing extra on a payment in kroner', () => {
    expect(html({})).not.toContain('Banken oppga');
  });
});
