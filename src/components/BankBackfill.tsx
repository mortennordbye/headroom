import { useState } from 'react';
import { History } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { intlLocale } from '../i18n/locale';
import { newTransferCount, type BackfillResult, type OlderRows } from '../lib/bankBackfill';
import { RESTORE_POINTS_ANCHOR } from './RestorePointsCard';
import { Button } from './ui/Button';

/**
 * Bank card: ask the banks for older rows once, and fill in the account fields the
 * stored rows miss (POST /api/bank/backfill). Shown while such rows exist, and
 * until the page is left after a run. The button is there only while a bank can be
 * asked with a chance of an answer; else each bank says why not.
 */
export function BankBackfill({ olderRows, disabled }: { olderRows: OlderRows; disabled: boolean }) {
  const { t, lang, applyBankSync, transferRules } = useFinance();
  const b = t.settings.bank.backfill;
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState('');
  const [result, setResult] = useState<(Pick<BackfillResult, 'uncertain' | 'cards' | 'banks' | 'olderRows'> & { filled: number; transfers: number }) | null>(null);

  const { missing, banks } = result?.olderRows ?? olderRows;
  if (missing === 0 && !result) return null;
  const canAsk = banks.some((x) => x.state === 'ready');

  const run = async () => {
    setRunning(true);
    setFailure('');
    setResult(null);
    try {
      const res = await fetch('/api/bank/backfill', { method: 'POST', headers: { 'X-Headroom-Source': 'ui' } });
      const data = await res.json() as BackfillResult & { needsRelink?: boolean };
      if (res.status === 409 && data.needsRelink) { setFailure(t.settings.bank.needsRelink); return; }
      if (!res.ok) { setFailure(b.error); return; }
      await applyBankSync(data.dailyTransactions, data.rev, data.prevRev);
      setResult({ ...data, filled: data.filled.length, transfers: newTransferCount(data, transferRules) });
    } catch {
      setFailure(b.error);
    } finally {
      setRunning(false);
    }
  };

  const bankLine = ({ bank, status, from, older, retryAt }: BackfillResult['banks'][number]) => {
    const text = {
      ok: from ? b.bankFrom : b.bankNothing, relink: b.bankRelink, rateLimited: b.bankRateLimited, failed: b.bankFailed,
      ready: '', waiting: b.bankWaiting, tooOld: from ? b.bankTooOld : b.bankTooOldNone,
    }[status];
    return [text, status === 'ok' && older > 0 ? b.bankOlder : '', retryAt && status !== 'ok' && status !== 'waiting' ? b.bankRetry : ''].filter(Boolean).join(' ')
      .replace('{bank}', () => bank ?? t.settings.bank.unknownBank)
      .replace('{date}', from ? from.split('-').reverse().join('.') : '')
      .replace('{n}', String(older))
      .replace('{when}', retryAt ? new Date(retryAt).toLocaleString(intlLocale(lang), { dateStyle: 'short', timeStyle: 'short' }) : '');
  };
  const count = (text: string, n: number) => text.replace('{n}', String(n));
  // A run says how each bank went. Before it, the banks that can't be asked now say why.
  const lines = result?.banks ?? banks.filter((x) => x.state !== 'ready').map(({ state, ...x }) => ({ ...x, status: state }));

  return (
    <div className="rounded-[8px] border p-3 space-y-2 text-[13px]" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
      <div className="font-medium" style={{ color: 'var(--text-1)' }}>{b.title}</div>
      {missing > 0 && <p>{count(b.desc, missing)}</p>}
      {missing > 0 && canAsk && (
        <>
          <p>{b.relinkHint}</p>
          <Button variant="secondary" size="sm" leadingIcon={<History size={14} />} disabled={disabled || running} onClick={() => void run()}>
            {running ? b.running : b.run}
          </Button>
        </>
      )}
      <div role="status">
        {failure && <p style={{ color: 'var(--negative)' }}>{failure}</p>}
        <ul className="space-y-1">
          {result && (
            <>
              <li style={{ color: 'var(--accent)' }}>{count(b.filled, result.filled)}</li>
              {result.filled > 0 && <li>{count(b.transfers, result.transfers)}</li>}
              {result.uncertain > 0 && <li>{count(b.uncertain, result.uncertain)}</li>}
              {result.cards > 0 && <li>{count(b.cards, result.cards)}</li>}
            </>
          )}
          {lines.map((x, i) => <li key={i} style={x.status === 'ok' && !x.older ? undefined : { color: 'var(--warning)' }}>{bankLine(x)}</li>)}
          {result && result.filled > 0 && (
            <li>
              {b.undo}{' '}
              <a href={`#${RESTORE_POINTS_ANCHOR}`} className="underline underline-offset-2" style={{ color: 'var(--accent)' }}>{t.settings.restorePoints.title}</a>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
