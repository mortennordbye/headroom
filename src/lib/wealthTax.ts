// The user's wealth tax from the app's own balances: one answer for the Assets
// page, the money-flow chart and the MCP. The rules are in `calcWealthTax`.
import type { Assets } from '../context/FinanceContext';
import { readCompaniesSummary } from './company/companies';
import { sumSavings } from './equity';
import { calcWealthTax, taxYearNow, type SpouseWealth, type WealthTaxBreakdown, type WealthTaxComponents } from './norwegianTax';
import { myHouseDebt, myHouseValue, ownershipShares, spouseHomeShare } from './ownership';
import type { Household } from './secondHome';

/** `otherDebt` is the non-mortgage debt; `month` picks the co-owners in force (default: now).
 *  `foreignPension` is the pension accounts abroad that count (`foreignTaxedWealth`).
 *  Unlisted shares count at their formuesverdi as shares, an ENK at full value (Selskaper). */
export function wealthTaxFor(
  assets: Assets, otherDebt: number, spouse?: SpouseWealth, year: number = taxYearNow(), month?: string,
  foreignPension = 0,
): WealthTaxBreakdown {
  return calcWealthTax(wealthTaxInputs(assets, otherDebt, spouse, month, foreignPension), year);
}

/** The balances behind `wealthTaxFor`. */
function wealthTaxInputs(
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

/** The same balances for a second home on top of them, with what can pay for it. */
export function secondHomeHousehold(
  assets: Assets, otherDebt: number, spouse?: SpouseWealth, month?: string, foreignPension = 0,
): Household {
  return {
    ...wealthTaxInputs(assets, otherDebt, spouse, month, foreignPension),
    cash: sumSavings(assets) + assets.bufferAccount,
    funds: assets.portfolio,
    homeValue: assets.houseValue,
    spouseHomeShare: spouseHomeShare(assets, month),
  };
}
