import React, { lazy, Suspense, useState, useTransition, useSyncExternalStore } from 'react';
import { Download } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import EditModal from './EditModal';
import { Button } from './ui/Button';
import { pendingGainReview, costBasis } from '../lib/gainReview';
import { holdingsImportsOpen, onHoldingsImportChange } from '../lib/holdings/importOpen';
import { parseLocaleNumber } from '../lib/validators';

const HoldingsImportModal = lazy(() => import('./holdings/HoldingsImportModal'));

// Asks for the unrealized gain the month an automation pays into the portfolio.
// The contribution moves the balance only — the gain follows the market, which
// the app has no feed for — so this is the one place the figure gets refreshed.
// The portfolio total comes along as a second field: the user is already looking
// at the account, so it costs nothing to confirm the sum we posted. A holdings
// import gives both figures and then answers the question. Mounted at
// the app root next to CatchupPrompt so it appears regardless of the page.
const GainReviewPrompt: React.FC = () => {
  const { t, lang, assets, resolveGainReview, formatCurrency } = useFinance();
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  // The question stays until the import has loaded, and the two swap in one commit (see modalHistory).
  const [loading, startLoading] = useTransition();
  const importsOpen = useSyncExternalStore(onHoldingsImportChange, holdingsImportsOpen);
  const review = pendingGainReview(assets);
  // Answered, here or in the tab the bookmark opened: the next question starts with
  // the form. And the page's own import, opened by the bookmark, replaces this one.
  const hidden = !review || importsOpen > 0;
  if (importing && hidden) setImporting(false);
  if (hidden) return null;

  const save = (values: Record<string, string>, changed: (key: string) => boolean) => {
    const unrealizedGain = parseLocaleNumber(values.unrealizedGain, lang);
    const portfolio = parseLocaleNumber(values.portfolio, lang);
    // A gain may be negative (a loss carries a latent tax benefit); a portfolio
    // may not — same rule the Formue page applies to these two fields.
    if (!Number.isFinite(unrealizedGain) || !Number.isFinite(portfolio) || portfolio < 0) {
      setError(t.gainReview.invalid);
      return;
    }
    setError('');
    // Left as shown = the portfolio as it is now: a posting can have moved it meanwhile.
    resolveGainReview({ unrealizedGain, portfolio: changed('portfolio') ? portfolio : assets.portfolio });
  };

  return (
    <Suspense fallback={null}>
    {importing ? <HoldingsImportModal fromGainReview onClose={() => setImporting(false)} /> : <EditModal
      title={t.gainReview.title}
      header={
        <div className="space-y-3">
          <p className="text-[12.5px] leading-relaxed text-[var(--text-2)]">
            {review.amount > 0
              ? t.gainReview.intro.replace('{amount}', formatCurrency(review.amount))
              : t.gainReview.introNoAmount}
          </p>
          <Button size="sm" variant="secondary" leadingIcon={<Download size={13} />} disabled={loading} onClick={() => startLoading(() => setImporting(true))}>
            {t.holdings.importButton}
          </Button>
        </div>
      }
      fields={[
        {
          key: 'unrealizedGain',
          label: t.unrealizedGain,
          type: 'number',
          value: String(assets.unrealizedGain),
          hint: t.gainReview.gainHint.replace('{basis}', formatCurrency(costBasis(assets))),
        },
        {
          key: 'portfolio',
          label: t.portfolio,
          type: 'number',
          value: String(assets.portfolio),
          hint: t.gainReview.portfolioHint.replace('{portfolio}', formatCurrency(assets.portfolio)),
        },
      ]}
      error={error}
      saveLabel={t.save}
      cancelLabel={t.gainReview.skip}
      onSave={save}
      onCancel={() => resolveGainReview(null)}
    />}
    </Suspense>
  );
};

export default GainReviewPrompt;
