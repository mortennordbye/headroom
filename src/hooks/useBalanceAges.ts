import { useMemo } from 'react';
import { useFinance } from '../context/FinanceContext';
import { balanceAges, trackedBalances, type BalanceAge } from '../lib/balanceStaleness';
import { currentMonthKey } from '../lib/date';

/** The age of each balance the user types in, live state, by touched-set path. */
export function useBalanceAges(): Map<string, BalanceAge> {
  const {
    assets, pension, debts, balanceSnapshots, touched,
    growthReturnRate, cashGrowthRate, cryptoGrowthRate, houseGrowthRate,
  } = useFinance();
  const nowKey = currentMonthKey();
  return useMemo(() => {
    const tracked = trackedBalances(assets, pension, debts, { growthReturnRate, cashGrowthRate, cryptoGrowthRate, houseGrowthRate });
    const ages = balanceAges(tracked, balanceSnapshots, touched, nowKey);
    return new Map(ages.map(a => [a.path, a]));
  }, [assets, pension, debts, balanceSnapshots, touched, growthReturnRate, cashGrowthRate, cryptoGrowthRate, houseGrowthRate, nowKey]);
}
