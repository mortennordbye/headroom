import { useState } from 'react';
import { History } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { newTransferCount, numberlessAccounts, rowsMissingAccount, type BackfillResult } from '../lib/bankBackfill';
import { RESTORE_POINTS_ANCHOR } from './RestorePointsCard';
import { Button } from './ui/Button';

/**
 * Bank card: ask the banks for older rows once, and fill in the account fields the
 * stored rows miss (POST /api/bank/backfill). Shown while such rows exist, and
 * until the page is left after a run.
 */
export function BankBackfill({ connections, disabled }: {
  connections: { accounts?: { key?: string; iban?: string | null }[] }[];
  disabled: boolean;
}) {
  const { t, applyBankSync, dailyTransactions, transferRules } = useFinance();
  const b = t.settings.bank.backfill;
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState('');
  const [result, setResult] = useState<{ filled: number; transfers: number; uncertain: number; banks: BackfillResult['banks'] } | null>(null);

  const missing = rowsMissingAccount(dailyTransactions, numberlessAccounts(connections)).length;
  if (missing === 0 && !result) return null;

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
      setResult({ filled: data.filled.length, transfers: newTransferCount(data, transferRules), uncertain: data.uncertain, banks: data.banks });
    } catch {
      setFailure(b.error);
    } finally {
      setRunning(false);
    }
  };

  const bankLine = ({ bank, status, from }: BackfillResult['banks'][number]) => {
    const name = bank ?? t.settings.bank.unknownBank;
    const text = status === 'ok' ? (from ? b.bankFrom : b.bankNothing) : { relink: b.bankRelink, rateLimited: b.bankRateLimited, failed: b.bankFailed }[status];
    return text.replace('{bank}', () => name).replace('{date}', from ? from.split('-').reverse().join('.') : '');
  };
  const count = (text: string, n: number) => text.replace('{n}', String(n));

  return (
    <div className="rounded-[8px] border p-3 space-y-2 text-[13px]" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
      <div className="font-medium" style={{ color: 'var(--text-1)' }}>{b.title}</div>
      {missing > 0 && (
        <>
          <p>{count(b.desc, missing)}</p>
          <p>{b.relinkHint}</p>
          <Button variant="secondary" size="sm" leadingIcon={<History size={14} />} disabled={disabled || running} onClick={() => void run()}>
            {running ? b.running : b.run}
          </Button>
        </>
      )}
      <div role="status">
        {failure && <p style={{ color: 'var(--negative)' }}>{failure}</p>}
        {result && (
          <ul className="space-y-1">
            <li style={{ color: 'var(--accent)' }}>{count(b.filled, result.filled)}</li>
            {result.filled > 0 && <li>{count(b.transfers, result.transfers)}</li>}
            {result.uncertain > 0 && <li>{count(b.uncertain, result.uncertain)}</li>}
            {result.banks.map((x, i) => <li key={i} style={x.status === 'ok' ? undefined : { color: 'var(--warning)' }}>{bankLine(x)}</li>)}
            {result.filled > 0 && (
              <li>
                {b.undo}{' '}
                <a href={`#${RESTORE_POINTS_ANCHOR}`} className="underline underline-offset-2" style={{ color: 'var(--accent)' }}>{t.settings.restorePoints.title}</a>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
