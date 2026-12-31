// The user's wealth tax from the app's own balances: one answer for the Assets
// page, the money-flow chart and the MCP. The rules are in `calcWealthTax`.
import type { Assets } from '../context/FinanceContext';
import { readCompaniesSummary } from './companies';
import { sumSavings } from './equity';
import { calcWealthTax, taxYearNow, type SpouseWealth, type WealthTaxBreakdown, type WealthTaxComponents } from './norwegianTax';
import { myHouseDebt, myHouseValue, ownershipShares } from './ownership';

/** `otherDebt` is the non-mortgage debt; `month` picks the co-owners in force (default: now).
 *  `foreignPension` is the pension accounts abroad that count (`foreignTaxedWealth`).
 *  Unlisted shares count at their formuesverdi as shares, an ENK at full value (Selskaper). */
export function wealthTaxFor(
  assets: Assets, otherDebt: number, spouse?: SpouseWealth, year: number = taxYearNow(), month?: string,
  foreignPension = 0,
): WealthTaxBreakdown {
  return calcWealthTax(wealthTaxInputs(assets, otherDebt, spouse, month, foreignPension), year);
}

/** The balances behind `wealthTaxFor`, for a what-if on top of them (a second home). */
export function wealthTaxInputs(
  assets: Assets, otherDebt: number, spouse?: SpouseWealth, month?: string, foreignPension = 0,
): WealthTaxComponents {
  const co = readCompaniesSummary(assets.companies);
  return {
    primaryHomeValue: myHouseValue(assets, month),
    primaryHomeShare: ownershipShares(assets, month).own,
    shares: assets.portfolio + co.wealthShares,
    otherAssets: assets.crypto + sumSavings(assets) + assets.bsu + assets.bufferAccount + co.wealthOther + foreignPension,
    debt: myHouseDebt(assets, month) + otherDebt,
    spouse,
  };
}
