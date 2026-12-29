import { useEffect, useMemo, useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { cardDues } from '../lib/cardBills';
import { localWall, reminderStatuses, wallDay, type ReminderStatus, type Wall } from '../lib/reminders';

/** The import reminders at the current local time. Re-checks every minute, so a
 *  reminder appears at its set time without a reload. */
export function useReminders(): { statuses: ReminderStatus[]; now: Wall } {
  const { reminders, payday, payslips, skatteetaten, holdings, debts, dailyTransactions, transferRules, accountLabels } = useFinance();
  const [now, setNow] = useState(() => localWall(new Date()));
  useEffect(() => {
    const id = setInterval(() => setNow(localWall(new Date())), 60_000);
    return () => clearInterval(id);
  }, []);
  const today = wallDay(now);
  const cards = useMemo(
    () => cardDues(debts, dailyTransactions, transferRules, accountLabels, today),
    [debts, dailyTransactions, transferRules, accountLabels, today],
  );
  const statuses = useMemo(() => reminderStatuses(reminders, {
    payday,
    payslipMonths: Object.keys(payslips),
    skatteetaten: skatteetaten ? { importedAt: skatteetaten.importedAt, lastMonth: skatteetaten.lastMonth } : null,
    holdings: { importedAt: holdings.importedAt, provider: holdings.provider },
    cards,
  }, now), [reminders, payday, payslips, skatteetaten, holdings, cards, now]);
  return { statuses, now };
}
