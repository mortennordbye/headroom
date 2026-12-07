import { useEffect, useMemo, useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { localWall, reminderStatuses, type ReminderStatus, type Wall } from '../lib/reminders';

/** The import reminders at the current local time. Re-checks every minute, so a
 *  reminder appears at its set time without a reload. */
export function useReminders(): { statuses: ReminderStatus[]; now: Wall } {
  const { reminders, payday, payslips, skatteetaten, holdings } = useFinance();
  const [now, setNow] = useState(() => localWall(new Date()));
  useEffect(() => {
    const id = setInterval(() => setNow(localWall(new Date())), 60_000);
    return () => clearInterval(id);
  }, []);
  const statuses = useMemo(() => reminderStatuses(reminders, {
    payday,
    payslipMonths: Object.keys(payslips),
    skatteetaten: skatteetaten ? { importedAt: skatteetaten.importedAt, lastMonth: skatteetaten.lastMonth } : null,
    holdings: { importedAt: holdings.importedAt, provider: holdings.provider },
  }, now), [reminders, payday, payslips, skatteetaten, holdings, now]);
  return { statuses, now };
}
