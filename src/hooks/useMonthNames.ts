import { useMemo } from 'react';
import { format, parse } from 'date-fns';
import { useFinanceSettings } from '../context/FinanceContext';
import { dateFnsLocale } from '../i18n/locale';
import { addMonthsKey } from '../lib/date';

/** Month keys as text: one month ('jun 2026'), and a list with the months in a row joined ('apr 2026–jun 2026'). */
export function useMonthNames() {
  const { lang } = useFinanceSettings();
  return useMemo(() => {
    const monthLabel = (key: string) => format(parse(key, 'yyyy-MM', new Date()), 'MMM yyyy', { locale: dateFnsLocale(lang) });
    const rangeLabel = (months: string[]) => {
      const runs: string[][] = [];
      for (const m of months) {
        const run = runs[runs.length - 1];
        if (run && addMonthsKey(run[run.length - 1], 1) === m) run.push(m);
        else runs.push([m]);
      }
      return runs.map(r => (r.length > 1 ? `${monthLabel(r[0])}–${monthLabel(r[r.length - 1])}` : monthLabel(r[0]))).join(', ');
    };
    return { monthLabel, rangeLabel };
  }, [lang]);
}
