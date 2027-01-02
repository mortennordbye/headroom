import React, { useState, useMemo, lazy, Suspense } from 'react';
import { Link } from 'react-router';
import {
  BarChart2,
  Percent,
  Home,
  PiggyBank,
  ArrowUpRight,
  Edit2,
  TrendingUp,
  Bitcoin,
  Shield,
  Briefcase,
  Building2,
  Plus,
  Check,
  Trash2,
  Download,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { ResponsiveContainer } from '../components/charts/ResponsiveContainer';
import { SpouseAssumedNote } from '../components/SpouseAssumedNote';
import { usePct } from '../hooks/usePct';
import { useFinance, DEFAULT_TAX_RATES, type Assets, type NumericAssetKey, type Debt, type Pension, type SavingsAccount, type BufferEarmark } from '../context/FinanceContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { RestoreDefaultsButton } from '../components/ui/RestoreDefaultsButton';
import { ChartSkeleton } from '../components/ui/Skeleton';
import { ProvenanceBadge } from '../components/ui/ProvenanceBadge';
import { provenanceOf } from '../lib/provenance';
import { useBalanceAges } from '../hooks/useBalanceAges';
import EditModal, { type ModalField } from '../components/EditModal';
import ConfirmModal from '../components/ConfirmModal';
import HistoryGapNote from '../components/HistoryGapNote';
import { EquityCompositionBar } from '../components/EquityCompositionBar';
import EquityHistoryTable from '../components/EquityHistoryTable';
import DebtSection from '../components/DebtSection';
import ChartTooltip from '../components/ChartTooltip';
import { CHART, AXIS_PROPS, AXIS_PROPS_Y, GRID_PROPS } from '../lib/chartColors';
import { useBalanceHistory } from '../hooks/useBalanceHistory';
import { snapshotHasAssumptions, fixedExpensesForMonth } from '../lib/snapshots';
import { SavingsAllocationPanel } from '../components/SavingsAllocationPanel';
import { computeEquityBreakdown, sumSavings } from '../lib/equity';
import { readCompaniesSummary } from '../lib/company/companies';
import { activeCoOwners, myHouseDebt, myHouseValue, ownershipShares } from '../lib/ownership';
import { assetGrowthProjection } from '../lib/assetProjection';
import { sumDebtByType, withLinkedPayments } from '../lib/debt';
import { mortgagePlanPaydown } from '../lib/savingsAllocation';
import { taxYearNow, wealthTaxParams } from '../lib/norwegianTax';
import { wealthTaxFor } from '../lib/wealthTax';
import { currentMonthKey } from '../lib/date';
import { bsuStatus, calcBsuTaxCredit } from '../lib/bsu';
import { parseLocaleNumber, parsePositiveNumber, isValidYearMonth } from '../lib/validators';
import { bufferSplit, earmarkActive } from '../lib/bufferEarmarks';
import { formatAxisInt } from '../lib/format';
import { currentMortgage } from '../lib/existingMortgage';
import { ProgressBar } from '../components/ui/ProgressBar';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { SectionLabel } from '../components/ui/SectionLabel';
import { FitText } from '../components/ui/FitText';
import HoldingsAllocationCard from '../components/holdings/HoldingsAllocationCard';
import HoldingsCard from '../components/holdings/HoldingsCard';
import { dateFnsLocale } from '../i18n/locale';
import { format, parseISO } from 'date-fns';
import { ImportBadge, ImportSourceBadge } from '../components/holdings/ImportSourceBadge';
import { holdingsFor, type HoldingsImport } from '../lib/holdings/model';
import { isPortfolioAccountType, portfolioAccount, taxFreeRoomNotes } from '../lib/holdings/askRoom';
import { HOLDINGS_IMPORT_HASH } from '../lib/holdings/importOpen';
import { decodeNordnetLinkPayload } from '../lib/holdings/nordnetLink';
import { useImportHash } from '../hooks/useImportHash';
import { privatePensionBalance } from '../lib/pension';
import { foreignAmountPath, foreignTaxedWealth, foreignWealthByYear, readForeignPensions, withForeignAmount } from '../lib/foreignPension';

interface ModalConfig {
  title: string;
  fields: ModalField[];
  /** `live` = the stored balances at the save. A field the user left alone keeps them: a
   *  posting or another client can have moved them while the dialog was open. */
  onSave: (values: Record<string, string>, changed: (key: string) => boolean, live: { assets: Assets; pension: Pension }) => void;
  error?: string;
}

// Stable fallback for snapshots recorded before debts were historized, so the
// history-mode memo deps don't churn on a fresh [] every render.
const NO_DEBTS: Debt[] = [];

const NetWorthCompositionChart = lazy(() => import('../components/charts/NetWorthCompositionChart'));
const AllocationDonut = lazy(() => import('../components/charts/AllocationDonut'));
const LiquidLockedBar = lazy(() => import('../components/charts/LiquidLockedBar'));
const DebtPayoffChart = lazy(() => import('../components/charts/DebtPayoffChart'));
const SavingsHistoryChart = lazy(() => import('../components/charts/SavingsHistoryChart'));
const HoldingsImportModal = lazy(() => import('../components/holdings/HoldingsImportModal'));

const AssetPage: React.FC = () => {
  const {
    t,
    assets: liveAssets,
    updateAsset,
    setBsuTotalDeposited,
    setPortfolioAccount,
    setBsuUsed,
    addSavingsAccount,
    updateSavingsAccount,
    removeSavingsAccount,
    setBufferEarmarks,
    formatCurrencyShort: formatCurrency,
    debts: liveDebts,
    growthReturnRate,
    setGrowthReturnRate,
    houseGrowthRate,
    setHouseGrowthRate,
    cashGrowthRate,
    setCashGrowthRate,
    cryptoGrowthRate,
    setCryptoGrowthRate,
    currentPlanMonthlySaving,
    pension: livePension,
    updatePension,
    markTouched,
    currentMortgage: liveMortgage,
    spouseWealth,
    restoreAssetTaxDefaults,
    restoreGrowthRateDefaults,
    balanceSnapshots,
    historyGaps,
    fixedExpenses: liveFixedExpenses,
    region,
    housingMode,
    setHousingMode,
    savingsAllocations,
    holdings,
    touched,
    lang,
  } = useFinance();
  const reduced = useReducedMotion();

  // Holdings import. The one-click bookmark opens /assets#holdings-import=…;
  // read that once, drop it from the address, and open the review step.
  // `seq` changes on every open, so a second link arriving while the modal is
  // open remounts it with the new data instead of keeping the old review.
  // An empty payload: the bookmark was clicked on another site and opened
  // Nordnet in a new tab; the modal waits, and closes when the data opens in
  // another Headroom tab.
  const [holdingsImport, setHoldingsImport] = useState<{ seq: number; initial?: HoldingsImport | null; error?: string | null; waiting?: boolean } | null>(null);
  const openHoldingsImport = (v: { initial?: HoldingsImport | null; error?: string | null; waiting?: boolean } = {}) =>
    setHoldingsImport(prev => ({ seq: (prev?.seq ?? 0) + 1, ...v }));
  useImportHash(HOLDINGS_IMPORT_HASH, (encoded) => {
    if (encoded === '') {
      openHoldingsImport({ waiting: true });
      return;
    }
    const parsed = decodeNordnetLinkPayload(encoded);
    openHoldingsImport(parsed === 'changed' ? { error: t.holdings.bookmarklet.changed } : parsed ? { initial: parsed } : { error: t.holdings.modal.linkError });
  }, () => setHoldingsImport(prev => (prev?.waiting ? null : prev)));

  // Time machine: when viewing a past month, render that month's snapshot (read-only).
  const hist = useBalanceHistory();
  // A quiet "updated N months ago" on a live balance that is stale (src/lib/balanceStaleness.ts).
  const balanceAges = useBalanceAges();
  const { fmtPct } = usePct();
  const staleBadge = (path: string) => {
    const age = hist.isLive ? balanceAges.get(path) : undefined;
    return age?.stale ? <ProvenanceBadge staleMonths={age.monthsOld} /> : null;
  };
  const assets = hist.snapshot?.assets ?? liveAssets;
  const pension = hist.snapshot?.pension ?? livePension;
  // Debts follow the viewed month too — never mix past assets with today's debt.
  // Snapshots from before debt historization have no `debts`; those months render
  // equity-only, matching what netWorthHistory recorded at the time.
  const debts = hist.isLive ? liveDebts : hist.snapshot?.debts ?? NO_DEBTS;
  // The fixed expenses that pay those debts down, from the same month.
  const fixedExpenses = fixedExpensesForMonth(balanceSnapshots, liveFixedExpenses, hist.activeKey, currentMonthKey());
  // Forward assumptions in history mode come from the month's snapshot (v2), so a
  // past-month projection reflects what was assumed then, not today's rates. v1
  // snapshots (no `assumptions`) fall back to live — the documented `?? live`
  // guard; cash/crypto rates are global preferences and stay live either way.
  const snapAssumptions = hist.snapshot?.assumptions;
  const projGrowthReturn = snapAssumptions?.growthReturnRate ?? growthReturnRate;
  const projHouseGrowth = snapAssumptions?.houseGrowthRate ?? houseGrowthRate;
  const assumptionsNotRecorded = hist.mode === 'recorded' && hist.snapshot != null && !snapshotHasAssumptions(hist.snapshot);
  // The mortgage the projections amortise: the viewed month's, read the same
  // way as today's (`currentMortgage`), so a past month uses the loan it had then.
  const mortgage = useMemo(
    () => (hist.snapshot
      ? currentMortgage(hist.snapshot.housingMode, hist.snapshot.assets, hist.snapshot.homeowner, hist.snapshot.transition, hist.activeKey)
      : liveMortgage),
    [hist.snapshot, hist.activeKey, liveMortgage],
  );
  const projMortgageTerm = mortgage.paymentTermMonths / 12;
  const totalDebt = debts.reduce((s, d) => s + Math.max(0, d.balance), 0);
  const studentDebt = sumDebtByType(debts, 'student');
  const { taxOnGain, shieldingUsed, netInvestment, houseEquity, cryptoTaxOnGain, netCrypto, totalEquity } = useMemo(
    () => computeEquityBreakdown(assets),
    [assets],
  );
  // True net worth also nets out non-mortgage debts (studielån, forbrukslån, …).
  const netWorth = totalEquity - totalDebt;
  // The user's share of a co-owned home (full amounts with no co-owners).
  const shares = ownershipShares(assets);
  // Read at render and kept in the memo deps, so an open tab moves on at New Year.
  const taxYear = taxYearNow();
  const hasCoOwners = activeCoOwners(assets.coOwners).length > 0;
  const myValue = myHouseValue(assets);
  const myDebt = myHouseDebt(assets);
  // Norwegian wealth tax (formuesskatt): primary home at 25%/70%, shares at 80%,
  // deposits/crypto/BSU/buffer at full value, minus debt after gjeldsreduksjon. Norway region only.
  const foreignWealth = foreignTaxedWealth(pension.foreignPensions);
  const wealthTax = useMemo(
    () => wealthTaxFor(assets, totalDebt, spouseWealth, taxYear, undefined, foreignWealth),
    [assets, totalDebt, spouseWealth, taxYear, foreignWealth],
  );
  // Summary "liabilities" figure: mortgage + other debt + net latent tax. Latent
  // tax can be negative (an unrealized-loss tax shield), so this can flip sign.
  const liabilitiesTotal = myDebt + taxOnGain + cryptoTaxOnGain + totalDebt;

    const [modal, setModal] = useState<ModalConfig | null>(null);
    const openModal = (config: ModalConfig) => setModal(config);
    const closeModal = () => setModal(null);
    // Savings accounts are structural (goals can source from them), so deletion
    // confirms — matching fixed expenses, goals and debts — rather than deleting
    // instantly.
    const [pendingSavingsDelete, setPendingSavingsDelete] = useState<string | null>(null);
    const [confirmBsuUsed, setConfirmBsuUsed] = useState(false);

    // Projection legend is click-to-toggle: clicking a bucket hides/shows its
    // area so the user can isolate one series (e.g. stocks vs house).
    const [hiddenBuckets, setHiddenBuckets] = useState<Set<string>>(() => new Set());
    const toggleBucket = (key: string) => setHiddenBuckets(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
    const projectionBuckets = [
      { key: 'stocks', label: t.bucketStocks, color: 'var(--forest)' },
      { key: 'crypto', label: t.bucketCrypto, color: 'var(--rust)' },
      { key: 'cash', label: t.bucketCash, color: 'var(--slate)' },
      { key: 'house', label: t.bucketHouse, color: 'var(--teal)' },
      ...(readCompaniesSummary(assets.companies).value !== 0 ? [{ key: 'companies', label: t.bucketCompanies, color: 'var(--brass)' }] : []),
      // Not buckets: the net-worth line (assets less all debt) and the band around it.
      { key: 'total', label: t.assetPage.projectionTotal, color: 'var(--text-1)' },
      { key: 'band', label: t.forecastPage.band, color: 'var(--accent)', swatchOpacity: 0.25 },
    ];

    // `allowNegative` is for unrealized gain/loss fields: a loss is a legitimate
    // negative value (it carries a deductible latent tax benefit). All other
    // asset amounts stay non-negative.
    const openAssetEdit = (label: string, currentVal: number, key: NumericAssetKey, allowNegative = false, hint?: string) => {
    openModal({
      title: label,
      fields: [{ key: 'value', label, type: 'number', value: currentVal.toString(), hint }],
      onSave: (vals, changed, live) => {
        const n = parseLocaleNumber(vals.value, lang);
        if (!isNaN(n) && (allowNegative || n >= 0)) updateAsset(key, changed('value') ? n : live.assets[key] ?? n);
        closeModal();
      },
    });
    };

    const openPensionEdit = (label: string, currentVal: number, key: 'otpBalance' | 'ipsBalance' | 'pkbBalance') => {
    openModal({
      title: label,
      fields: [{ key: 'value', label, type: 'number', value: currentVal.toString() }],
      onSave: (vals, changed, live) => {
        const n = parseLocaleNumber(vals.value, lang);
        if (!isNaN(n) && n >= 0) updatePension(key, changed('value') ? n : live.pension[key] ?? n);
        closeModal();
      },
    });
    };

    const openForeignPensionEdit = (id: string, name: string, currentVal: number) => {
    const config: ModalConfig = {
      title: name,
      fields: [{ key: 'value', label: t.foreignPension.amount, type: 'number', value: currentVal.toString(), hint: t.foreignPension.balanceHint }],
      onSave: (vals, changed, live) => {
        const n = parseLocaleNumber(vals.value, lang);
        const row = live.pension.foreignPensions?.find(r => r.id === id);
        // A row deleted meanwhile stays deleted.
        if (!row) { setModal({ ...config, error: t.foreignPension.rowGone }); return; }
        if (!isNaN(n) && n >= 0) {
          updatePension('foreignPensions', withForeignAmount(live.pension.foreignPensions, id, changed('value') ? n : row.amount));
          markTouched(foreignAmountPath(id));
        }
        closeModal();
      },
    };
    openModal(config);
    };

    // Add or edit a named savings account (name + balance).
    const editSavingsAccount = (acc?: SavingsAccount) => {
    openModal({
      title: acc ? acc.name : t.assetPage.addSavingsAccount,
      fields: [
        { key: 'name', label: t.assetPage.accountName, type: 'text', value: acc?.name ?? '' },
        { key: 'balance', label: t.savings, type: 'number', value: (acc?.balance ?? 0).toString() },
      ],
      onSave: (vals, changed) => {
        const name = vals.name.trim() || t.savings;
        const parsed = parseLocaleNumber(vals.balance, lang);
        const balance = isNaN(parsed) || parsed < 0 ? 0 : parsed;
        if (acc) updateSavingsAccount(acc.id, changed('balance') ? { name, balance } : { name });
        else addSavingsAccount(name, balance);
        closeModal();
      },
    });
    };

    // Add or edit a part of the buffer set aside for a known cost (label, amount, optional last month).
    const bufferEarmarks = liveAssets.bufferEarmarks ?? [];
    const editEarmark = (e?: BufferEarmark) => {
    const config: ModalConfig = {
      title: e ? e.label : t.assetPage.earmarkAdd,
      fields: [
        { key: 'label', label: t.assetPage.earmarkLabel, type: 'text', value: e?.label ?? '' },
        { key: 'amount', label: t.assetPage.earmarkAmount, type: 'number', value: e ? e.amount.toString() : '' },
        { key: 'until', label: t.assetPage.earmarkUntil, type: 'monthpicker', pickerMode: 'month', value: e?.until ?? '', hint: t.assetPage.earmarkUntilHint },
      ],
      onSave: (vals) => {
        const label = vals.label.trim();
        const amount = parsePositiveNumber(vals.amount, lang);
        if (!label || amount === null) {
          setModal({ ...config, error: t.validation.fillAllFields });
          return;
        }
        const next: BufferEarmark = {
          id: e?.id ?? crypto.randomUUID(), label, amount,
          ...(isValidYearMonth(vals.until) ? { until: vals.until } : {}),
        };
        setBufferEarmarks(e ? bufferEarmarks.map(x => (x.id === e.id ? next : x)) : [...bufferEarmarks, next]);
        closeModal();
      },
    };
    openModal(config);
    };
    const nowKey = currentMonthKey();
    const buffer = bufferSplit(liveAssets.bufferAccount, bufferEarmarks, nowKey);

    const savingsAccounts = assets.savingsAccounts ?? [];
    const annualSavings = Math.max(0, currentPlanMonthlySaving * 12);
  const cashStart = sumSavings(assets) + assets.bsu + assets.bufferAccount;
  // BSU room against the annual + lifetime caps, from the live balance and the
  // snapshot history (only shown live; history mode is read-only/dimmed).
  const bsu = useMemo(
    () => bsuStatus(liveAssets.bsu, balanceSnapshots, new Date().getFullYear(), liveAssets.bsuTotalDeposited),
    [liveAssets.bsu, balanceSnapshots, liveAssets.bsuTotalDeposited],
  );
  // Optional deposit total: empty clears it (lifetime room falls back to the balance).
  const openBsuDepositedEdit = () => {
    openModal({
      title: t.assetPage.bsuTotalDeposited,
      fields: [{
        key: 'value', label: t.assetPage.bsuTotalDeposited, type: 'number',
        value: liveAssets.bsuTotalDeposited?.toString() ?? '', hint: t.assetPage.bsuTotalDepositedHint,
      }],
      onSave: (vals, changed) => {
        if (!changed('value')) { closeModal(); return; }
        if (vals.value.trim() === '') setBsuTotalDeposited(undefined);
        else {
          const n = parseLocaleNumber(vals.value, lang);
          if (!isNaN(n) && n >= 0) setBsuTotalDeposited(n);
        }
        closeModal();
      },
    });
  };
  // The portfolio's account type and the tax-free room of an ASK: from the import, else typed in.
  const account = useMemo(() => portfolioAccount(liveAssets, holdings), [liveAssets, holdings]);
  const accountSourceBadge = (source: 'import' | 'manual' | null, at: string | null | undefined) =>
    source === 'import' && at ? <ImportBadge at={at} /> : source === 'manual' ? <ProvenanceBadge kind="custom" /> : null;
  const depositsDay = account.depositsAsOf
    ? format(parseISO(account.depositsAsOf), 'PP', { locale: dateFnsLocale(lang) }).replace(/\.$/, '') : '';
  const taxFreeRoomNote = account.roomUnknown
    ? t.assetPage.taxFreeRoomWhy[account.roomUnknown]
    : taxFreeRoomNotes(account).map(n => t.assetPage.taxFreeRoomNotes[n].replace('{date}', depositsDay)).join(' ');
  const openPortfolioAccountEdit = () => {
    const p = t.assetPage;
    // An import that knows the ASK leaves only its deposits to type in.
    const knownAsk = account.typeSource === 'import';
    const config: ModalConfig = {
      title: p.portfolioAccount,
      fields: [
        ...(knownAsk ? [] : [{
          key: 'type', label: p.portfolioAccountType, type: 'select' as const, value: liveAssets.portfolioAccountType ?? '',
          options: [
            { value: '', label: p.portfolioAccountUnset },
            { value: 'aksjesparekonto', label: p.portfolioAccountTypes.aksjesparekonto },
            { value: 'ordinary', label: p.portfolioAccountTypes.ordinary },
          ],
        }]),
        {
          key: 'deposits', label: account.type === 'both' ? p.portfolioDepositsBoth : p.portfolioDeposits, type: 'number', value: liveAssets.portfolioDeposits?.toString() ?? '',
          hint: account.type === 'both' ? p.portfolioDepositsBothHint : p.portfolioDepositsHint, showWhen: (v) => knownAsk || v.type === 'aksjesparekonto',
        },
      ],
      onSave: (vals, changed, live) => {
        const picked = changed('type') ? vals.type : live.assets.portfolioAccountType;
        const type = knownAsk ? 'aksjesparekonto' : isPortfolioAccountType(picked) ? picked : undefined;
        const typed = type === 'aksjesparekonto' && changed('deposits') ? vals.deposits.trim() : '';
        const n = type === 'aksjesparekonto' && !changed('deposits') ? live.assets.portfolioDeposits
          : typed === '' ? undefined : parseLocaleNumber(typed, lang);
        if (n !== undefined && !(Number.isFinite(n) && n >= 0)) {
          setModal({ ...config, error: t.balanceCheck.invalid });
          return;
        }
        setPortfolioAccount(type, n);
        closeModal();
      },
    };
    openModal(config);
  };
  // BSU income-tax credit (10%, under-34, non-homeowner) on this year's deposit.
  const bsuAge = pension.birthYear > 1900 ? new Date().getFullYear() - pension.birthYear : -1;
  const bsuOwnsHome = housingMode !== 'first_buyer';
  const bsuCredit = calcBsuTaxCredit(assets.bsuAnnualContribution, { age: bsuAge, ownsHome: bsuOwnsHome });
  const bsuHasContribution = assets.bsuAnnualContribution > 0;
  // Stacked buckets plus a bear/bull band around the total (src/lib/assetProjection.ts).
  // The month in render scope, so the projection (and its wealth-tax year) moves on with it.
  const projectionMonth = currentMonthKey();
  const growth = useMemo(
    () => assetGrowthProjection({
      start: { stocks: netInvestment, crypto: netCrypto, cash: cashStart, house: houseEquity, companies: assets.companies },
      homeValue: myValue,
      mortgage: {
        balance: mortgage.balance, ratePct: mortgage.ratePct, termYears: projMortgageTerm, loanType: mortgage.loanType,
        extraMonthly: mortgagePlanPaydown(mortgage, fixedExpenses, savingsAllocations),
      },
      annualSavings,
      rates: { stocks: projGrowthReturn, crypto: cryptoGrowthRate, cash: cashGrowthRate, house: projHouseGrowth },
      debts: withLinkedPayments(debts, fixedExpenses, savingsAllocations),
      monthKey: projectionMonth,
      region,
      ownShare: shares.own,
      spouse: spouseWealth,
      foreignWealthByYear: foreignWealthByYear(pension, Number(projectionMonth.slice(0, 4)), 15),
      years: 15,
    }),
    [netInvestment, netCrypto, cashStart, houseEquity, assets.companies, myValue, mortgage, projMortgageTerm, annualSavings, projGrowthReturn, cryptoGrowthRate, cashGrowthRate, projHouseGrowth, debts, fixedExpenses, savingsAllocations, region, shares.own, spouseWealth, pension, projectionMonth]
  );
  const projectionData = growth.points;
  const mortgageBalances = growth.mortgageByYear;

  const editRate = (label: string, current: number, onCommit: (v: number) => void) => {
    openModal({
      title: label,
      fields: [{ key: 'rate', label: t.annualReturn, type: 'number', value: current.toString() }],
      onSave: (vals) => {
        const n = parseLocaleNumber(vals.rate, lang);
        if (!isNaN(n) && n >= 0 && n <= 100) onCommit(n);
        closeModal();
      },
    });
  };

  const cashTotal = assets.bsu + sumSavings(assets) + assets.bufferAccount;
  const pensionTotal = privatePensionBalance(pension);
  // Allocation / liquidity views. Liquid = what you can actually reach today;
  // locked = property equity + pension (tied up / retirement-locked).
  const liquidWealth = netInvestment + netCrypto + cashTotal;
  const lockedWealth = houseEquity + pensionTotal;
  const projectionStartYear = new Date().getFullYear();
  return (
    <>
    <div
      className={`space-y-6 md:space-y-7 ${hist.isLive ? '' : 'pointer-events-none select-none'}`}
      style={{ opacity: hist.isLive ? 1 : 0.92 }}
    >
      {/* Hero header */}
      <header className="max-w-4xl">
        <div className="text-[12px] uppercase tracking-[0.16em] font-semibold mb-3" style={{ color: 'var(--accent)' }}>
          {t.assetPage.heroKicker}
        </div>
        <h1 className="font-serif text-4xl md:text-6xl font-medium leading-[1.05] tracking-[-0.01em]">
          {t.assetPage.heroTitlePre}<em className="font-serif italic" style={{ color: 'var(--brass)' }}>{t.assetPage.heroTitleEm}</em>{t.assetPage.heroTitlePost}
        </h1>
        <p className="mt-3 text-[15px] leading-[1.55] max-w-2xl" style={{ color: 'var(--text-2)' }}>
          {t.assetPage.heroSummaryEquity}{formatCurrency(netWorth)}{t.assetPage.heroSummaryInvestment}{formatCurrency(netInvestment)}{t.assetPage.heroSummaryProperty}{formatCurrency(houseEquity)}{t.assetPage.heroSummaryCash}{formatCurrency(cashTotal)}.
        </p>
        {hist.mode === 'recorded' && historyGaps[hist.activeKey] && (
          <HistoryGapNote months={[hist.activeKey]} className="mt-3 pointer-events-auto" />
        )}
        {hist.mode === 'recorded' && hist.snapshot?.debtsEstimated && (
          <p className="mt-3 text-[13px]" style={{ color: 'var(--text-3)' }}>{t.historyFill.monthEstimated}</p>
        )}
      </header>

      {/* A first buyer with a home on this page: it counts in net worth, but its
          debt is held flat (a first buyer has no current loan to amortise).
          Homeowner mode projects it on the loan's own rate and term. */}
      {hist.isLive && housingMode === 'first_buyer' && (liveAssets.houseValue > 0 || liveAssets.houseDebt > 0) && (
        <Card padding="md" className="flex flex-col sm:flex-row sm:items-center gap-3">
          <span className="flex items-start gap-3 min-w-0 flex-1">
            <span
              className="shrink-0 grid place-items-center w-8 h-8 rounded-full"
              style={{ background: 'var(--accent-bg)', color: 'var(--accent)' }}
            >
              <Home size={16} />
            </span>
            <p className="text-[14px] leading-snug [overflow-wrap:anywhere]" style={{ color: 'var(--text-1)' }}>
              {t.assetPage.firstBuyerHomeNudge}
            </p>
          </span>
          <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setHousingMode('homeowner')}>
            {t.assetPage.switchToHomeowner}
          </Button>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6">
        {/* Left column */}
        <div className="space-y-4 md:space-y-6">
          {/* Market Positions */}
          <Card data-tour="market-positions" padding="none" className="p-5 md:p-7 space-y-5">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-[var(--border)]">
              <div className="flex items-center gap-2">
                <BarChart2 size={14} strokeWidth={2} className="text-[var(--text-2)]" />
                <SectionLabel as="h2">{t.marketPositions}</SectionLabel>
              </div>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {hist.isLive && (
                  <Button size="sm" variant="secondary" leadingIcon={<Download size={13} />} onClick={() => openHoldingsImport()}>
                    {t.holdings.importButton}
                  </Button>
                )}
                <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={restoreAssetTaxDefaults} />
              </div>
            </div>
            <div className="space-y-0">
              <AssetRow
                label={t.portfolio}
                value={assets.portfolio}
                onEdit={() => openAssetEdit(t.portfolio, assets.portfolio, 'portfolio')}
                formatCurrency={formatCurrency}
                badge={hist.isLive && <><ImportSourceBadge field="portfolio" current={assets.portfolio} />{staleBadge('assets.portfolio')}</>}
              />
              <AssetRow
                label={t.unrealizedGain}
                value={assets.unrealizedGain}
                onEdit={() => openAssetEdit(t.unrealizedGain, assets.unrealizedGain, 'unrealizedGain', true)}
                formatCurrency={formatCurrency}
                badge={hist.isLive && <ImportSourceBadge field="unrealizedGain" current={assets.unrealizedGain} />}
              />
              <AssetRow
                label={t.shieldingDeduction}
                value={assets.shieldingDeduction}
                onEdit={() => openAssetEdit(t.shieldingDeduction, assets.shieldingDeduction, 'shieldingDeduction')}
                formatCurrency={formatCurrency}
                icon={<Shield size={12} className="text-[var(--text-2)]" />}
              />
              {hist.isLive && region === 'no' && (
                <AssetRow
                  label={t.assetPage.portfolioAccountType}
                  value={0}
                  onEdit={account.typeSource === 'import' ? undefined : openPortfolioAccountEdit}
                  formatCurrency={() => (account.type ? t.assetPage.portfolioAccountTypes[account.type] : t.assetPage.portfolioAccountUnset)}
                  badge={accountSourceBadge(account.typeSource, holdings.importedAt)}
                />
              )}
              {hist.isLive && region === 'no' && (account.type === 'aksjesparekonto' || account.type === 'both') && (
                <>
                  <AssetRow
                    label={account.type === 'both' ? t.assetPage.portfolioDepositsBoth : t.assetPage.portfolioDeposits}
                    value={account.deposits ?? 0}
                    onEdit={account.importDecides ? undefined : openPortfolioAccountEdit}
                    formatCurrency={account.deposits === null ? () => t.assetPage.portfolioAccountUnset : formatCurrency}
                    badge={accountSourceBadge(account.depositsSource, account.depositsAsOf)}
                  />
                  <div className="py-3.5 border-b border-[var(--border)]">
                    <div className="flex justify-between items-center gap-2 text-[13px] font-medium text-[var(--text-2)]">
                      <span>{t.assetPage.taxFreeRoom}</span>
                      <span className="font-mono whitespace-nowrap">
                        {account.taxFreeRoom === null ? t.assetPage.taxFreeRoomUnknown
                          : account.taxFreeRoomIsMax ? t.assetPage.taxFreeRoomUpTo.replace('{amount}', formatCurrency(account.taxFreeRoom))
                          : formatCurrency(account.taxFreeRoom)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-3)]">{taxFreeRoomNote}</p>
                  </div>
                </>
              )}
              <AssetRow
                label={t.taxRate}
                value={assets.taxRate}
                onEdit={() => openAssetEdit(t.taxRate, assets.taxRate, 'taxRate')}
                formatCurrency={(v) => fmtPct(v, 2)}
                icon={<Percent size={12} className="text-[var(--text-2)]" />}
                badge={<ProvenanceBadge kind={provenanceOf(assets.taxRate, DEFAULT_TAX_RATES.stockTaxRate, 'assets.taxRate' in touched)} />}
              />
              <LatentTaxLine
                amount={taxOnGain}
                liabilityLabel={t.liabilityReserve}
                benefitLabel={t.taxShieldReserve}
                formatCurrency={formatCurrency}
                note={shieldingUsed > 0 ? t.shieldingApplied.replace('{amount}', formatCurrency(shieldingUsed)) : undefined}
              />
              <div className="flex justify-between py-3 text-[14px] font-semibold text-[var(--text-1)]">
                <span>{t.netLiquidity}</span>
                <span className="font-mono text-[var(--positive)]">{formatCurrency(netInvestment)}</span>
              </div>
            </div>
          </Card>

          {hist.isLive && <HoldingsAllocationCard />}

          {/* Real Estate */}
          <Card data-tour="real-estate" padding="none" className="p-5 md:p-7 space-y-5">
            <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
              <Home size={14} strokeWidth={2} className="text-[var(--text-2)]" />
              <SectionLabel as="h2">{t.realEstate}</SectionLabel>
            </div>
            <div className="space-y-0">
              <AssetRow
                label={t.houseValue}
                value={assets.houseValue}
                onEdit={() => openAssetEdit(t.houseValue, assets.houseValue, 'houseValue')}
                formatCurrency={formatCurrency}
                badge={<>{hasCoOwners && <ShareNote label={t.ownership.yourShare} value={formatCurrency(Math.round(myValue))} />}{staleBadge('assets.houseValue')}</>}
              />
              <AssetRow
                label={t.houseDebt}
                value={assets.houseDebt}
                onEdit={() => openAssetEdit(t.houseDebt, assets.houseDebt, 'houseDebt', false, mortgage.loanType === 'serial' ? t.loanPage.serialBalanceHint : undefined)}
                formatCurrency={formatCurrency}
                isNegative
                badge={<>{hasCoOwners && <ShareNote label={t.ownership.yourShare} value={formatCurrency(Math.round(myDebt))} />}{staleBadge('assets.houseDebt')}</>}
              />
              <div className="flex justify-between py-3 text-[14px] font-semibold text-[var(--text-1)] border-t border-[var(--border)] mt-1">
                <span>{t.propertyEquity}{hasCoOwners ? ` · ${t.ownership.yourShare}` : ''}</span>
                <span className="font-mono text-[var(--positive)]">{formatCurrency(houseEquity)}</span>
              </div>
            </div>
          </Card>

          {/* Companies (Formue → Selskaper): the user's direct share, counted in net worth */}
          {readCompaniesSummary(assets.companies).value !== 0 && (
            <Card padding="none" className="p-5 md:p-7 space-y-5">
              <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
                <Building2 size={14} strokeWidth={2} className="text-[var(--text-2)]" />
                <SectionLabel as="h2">{t.bucketCompanies}</SectionLabel>
              </div>
              <div className="flex justify-between py-1 text-[14px] font-semibold text-[var(--text-1)]">
                <span>{t.assetPage.companiesShare}</span>
                <span className="font-mono text-[var(--positive)]">{formatCurrency(readCompaniesSummary(assets.companies).value)}</span>
              </div>
              {hist.isLive && (
                <Link to="/companies" className="inline-flex items-center gap-1 text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                  {t.assetPage.openCompanies}<ArrowUpRight size={12} />
                </Link>
              )}
            </Card>
          )}

          {/* Pension wealth (locked — not in totalEquity) */}
          <Card data-tour="pension" padding="none" className="p-5 md:p-7 space-y-5">
            <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
              <Briefcase size={14} strokeWidth={2} className="text-[var(--text-2)]" />
              <SectionLabel as="h2">{t.pensionWealth}</SectionLabel>
            </div>
            <div className="space-y-0">
              <AssetRow
                label={t.otpBalance}
                value={pension.otpBalance}
                onEdit={() => openPensionEdit(t.otpBalance, pension.otpBalance, 'otpBalance')}
                formatCurrency={formatCurrency}
                badge={staleBadge('pension.otpBalance')}
              />
              <AssetRow
                label={t.ipsBalance}
                value={pension.ipsBalance}
                onEdit={() => openPensionEdit(t.ipsBalance, pension.ipsBalance, 'ipsBalance')}
                formatCurrency={formatCurrency}
                badge={staleBadge('pension.ipsBalance')}
              />
              {((pension.pkbBalance ?? 0) > 0 || (hist.isLive && holdingsFor(holdings, 'pkb').length > 0)) && (
                <>
                  <AssetRow
                    label={t.pkbBalance}
                    value={pension.pkbBalance ?? 0}
                    onEdit={() => openPensionEdit(t.pkbBalance, pension.pkbBalance ?? 0, 'pkbBalance')}
                    formatCurrency={formatCurrency}
                    badge={hist.isLive && <><ImportSourceBadge field="pkb" current={pension.pkbBalance ?? 0} />{staleBadge('pension.pkbBalance')}</>}
                  />
                  {hist.isLive && holdingsFor(holdings, 'pkb').map(({ account, holding }, i) => (
                    <div key={`${account.id}-${i}`} className="flex justify-between gap-3 py-1.5 pl-4 text-[12px] border-b border-[var(--border)]" style={{ color: 'var(--text-2)' }}>
                      <span className="min-w-0 [overflow-wrap:anywhere]">{holding.kind === 'cash' ? t.holdings.kinds.cash : holding.name}</span>
                      <span className="font-mono whitespace-nowrap">{formatCurrency(holding.value)}</span>
                    </div>
                  ))}
                </>
              )}
              {readForeignPensions(pension.foreignPensions).filter(f => f.kind === 'account').map(f => (
                <AssetRow
                  key={f.id}
                  label={f.name}
                  value={f.amount}
                  onEdit={() => openForeignPensionEdit(f.id, f.name, f.amount)}
                  formatCurrency={formatCurrency}
                  badge={staleBadge(foreignAmountPath(f.id))}
                />
              ))}
              <div className="flex justify-between py-3 text-[14px] font-semibold text-[var(--text-1)] border-t border-[var(--border)] mt-1">
                <span>{t.pensionWealth}</span>
                <span className="font-mono text-[var(--positive)]">{formatCurrency(pensionTotal)}</span>
              </div>
              <p className="text-[11px] mt-2" style={{ color: 'var(--text-3)' }}>
                {t.assetPage.pensionLockedNote}
              </p>
            </div>
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-4 md:space-y-6">
          {/* Cash Reserves */}
          <Card data-tour="cash-reserves" padding="none" className="p-5 md:p-7 space-y-5">
            <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
              <PiggyBank size={14} strokeWidth={2} className="text-[var(--text-2)]" />
              <SectionLabel as="h2">{t.cashReserves}</SectionLabel>
            </div>
            <div className="space-y-0">
              {/* A used BSU is closed: one row with an undo, nothing to edit. */}
              {hist.isLive && liveAssets.bsuUsed ? (
                <div className="flex justify-between items-center gap-3 py-3.5 border-b border-[var(--border)]">
                  <span className="text-[13px] font-medium text-[var(--text-2)]">{t.bsu}</span>
                  <span className="flex items-center gap-2.5 shrink-0">
                    <span className="text-[12px] rounded-[6px] border border-[var(--border)] px-2 py-0.5 text-[var(--text-2)]">
                      {t.assetPage.bsuUsedTag}
                    </span>
                    <button
                      type="button"
                      onClick={() => setBsuUsed(false)}
                      className="text-[12px] font-medium transition-colors"
                      style={{ color: 'var(--accent)' }}
                    >
                      {t.assetPage.bsuUsedUndo}
                    </button>
                  </span>
                </div>
              ) : (<>
              <AssetRow
                label={t.bsu}
                value={assets.bsu}
                onEdit={() => openAssetEdit(t.bsu, assets.bsu, 'bsu')}
                formatCurrency={formatCurrency}
                badge={staleBadge('assets.bsu')}
              />
              {hist.isLive && (
                <AssetRow
                  label={t.assetPage.bsuTotalDeposited}
                  value={liveAssets.bsuTotalDeposited ?? 0}
                  onEdit={openBsuDepositedEdit}
                  formatCurrency={liveAssets.bsuTotalDeposited === undefined ? () => t.assetPage.bsuTotalDepositedUnset : formatCurrency}
                />
              )}
              {hist.isLive && (
                <AssetRow
                  label={t.assetPage.bsuContribution}
                  value={assets.bsuAnnualContribution}
                  onEdit={() => openAssetEdit(t.assetPage.bsuContribution, assets.bsuAnnualContribution, 'bsuAnnualContribution')}
                  formatCurrency={formatCurrency}
                />
              )}
              {hist.isLive && bsuHasContribution && (
                <div className="flex justify-between items-baseline text-[11px] px-1 pb-2 -mt-1">
                  <span style={{ color: 'var(--text-2)' }}>{t.assetPage.bsuTaxCredit}</span>
                  <span className="font-mono font-medium" style={{ color: bsuCredit > 0 ? 'var(--positive)' : 'var(--text-3)' }}>
                    {bsuCredit > 0 ? formatCurrency(bsuCredit) : t.assetPage.bsuNotEligible}
                  </span>
                </div>
              )}
              {hist.isLive && bsu.balance > 0 && (
                <div className="rounded-[6px] bg-[var(--bg-raised)] border border-[var(--border)] p-3 mt-1 mb-1 space-y-2.5">
                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <span style={{ color: 'var(--text-2)' }}>{t.assetPage.bsuAnnualRoom}</span>
                      <span className="font-mono font-medium" style={{ color: bsu.atAnnualCap ? 'var(--positive)' : 'var(--text-1)' }}>
                        {formatCurrency(bsu.annualRoomLeft)} {t.assetPage.bsuRoomLeft}
                      </span>
                    </div>
                    <ProgressBar pct={Math.min(100, (bsu.contributedThisYear / bsu.annualCap) * 100)} square color={bsu.atAnnualCap ? 'var(--positive)' : 'var(--accent)'} />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <span style={{ color: 'var(--text-2)' }}>{t.assetPage.bsuLifetimeRoom}</span>
                      <span className="font-mono font-medium" style={{ color: bsu.atLifetimeCap ? 'var(--positive)' : 'var(--text-1)' }}>
                        {formatCurrency(bsu.lifetimeRoomLeft)} {t.assetPage.bsuRoomLeft}
                      </span>
                    </div>
                    <ProgressBar pct={Math.min(100, (bsu.lifetimeCounted / bsu.lifetimeCap) * 100)} square color={bsu.atLifetimeCap ? 'var(--positive)' : 'var(--teal)'} />
                  </div>
                  <p className="text-[10px]" style={{ color: 'var(--text-3)' }}>
                    {t.assetPage.bsuNote} {bsu.lifetimeBasis === 'deposits' ? t.assetPage.bsuBasisDeposits : t.assetPage.bsuBasisBalance}
                  </p>
                </div>
              )}
              {hist.isLive && (
                <button
                  type="button"
                  onClick={() => setConfirmBsuUsed(true)}
                  className="flex items-center gap-1.5 py-3 text-[12px] font-medium transition-colors border-b border-[var(--border)] w-full"
                  style={{ color: 'var(--accent)' }}
                >
                  <Check size={13} /> {t.assetPage.bsuMarkUsed}
                </button>
              )}
              </>)}
              {savingsAccounts.map(acc => (
                <SavingsAccountRow
                  key={acc.id}
                  account={acc}
                  formatCurrency={formatCurrency}
                  onEdit={() => editSavingsAccount(acc)}
                  onRemove={() => setPendingSavingsDelete(acc.id)}
                  removeLabel={`${t.delete} — ${acc.name}`}
                  badge={staleBadge(`assets.savingsAccounts.${acc.id}.balance`)}
                />
              ))}
              <button
                type="button"
                onClick={() => editSavingsAccount()}
                className="flex items-center gap-1.5 py-3 text-[12px] font-medium transition-colors"
                style={{ color: 'var(--accent)' }}
              >
                <Plus size={13} /> {t.assetPage.addSavingsAccount}
              </button>
              <AssetRow
                label={t.bufferAccount}
                value={assets.bufferAccount}
                onEdit={() => openAssetEdit(t.bufferAccount, assets.bufferAccount, 'bufferAccount')}
                formatCurrency={formatCurrency}
                badge={staleBadge('assets.bufferAccount')}
                icon={<Shield size={12} className="text-[var(--text-2)]" />}
              />
              {/* Parts of the buffer set aside for known costs. Live only: they
                  are not recorded in history. */}
              {hist.isLive && (
                <div className="pl-4">
                  {bufferEarmarks.map(e => (
                    <SavingsAccountRow
                      key={e.id}
                      account={{
                        id: e.id,
                        name: `${e.label}${e.until ? ` · ${(earmarkActive(e, nowKey) ? t.assetPage.earmarkUntilTag : t.assetPage.earmarkExpiredTag).replace('{date}', e.until)}` : ''}`,
                        balance: e.amount,
                      }}
                      formatCurrency={formatCurrency}
                      onEdit={() => editEarmark(e)}
                      onRemove={() => setBufferEarmarks(bufferEarmarks.filter(x => x.id !== e.id))}
                      removeLabel={`${t.delete} — ${e.label}`}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={() => editEarmark()}
                    className="flex items-center gap-1.5 py-3 text-[12px] font-medium transition-colors"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Plus size={13} /> {t.assetPage.earmarkAdd}
                  </button>
                  {buffer.earmarked > 0 && (
                    <div className="flex justify-between items-baseline text-[12px] pb-2">
                      <span style={{ color: 'var(--text-2)' }}>{t.assetPage.bufferFree}</span>
                      <span className="font-mono font-medium text-[var(--text-1)]">{formatCurrency(buffer.free)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </Card>

          {/* Crypto */}
          <Card data-tour="crypto" padding="none" className="p-5 md:p-7 space-y-5">
            <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
              <Bitcoin size={14} strokeWidth={2} className="text-[var(--text-2)]" />
              <SectionLabel as="h2">{t.crypto}</SectionLabel>
            </div>
            <div className="space-y-0">
              <AssetRow
                label={t.cryptoPortfolio}
                value={assets.crypto}
                onEdit={() => openAssetEdit(t.cryptoPortfolio, assets.crypto, 'crypto')}
                formatCurrency={formatCurrency}
                badge={staleBadge('assets.crypto')}
              />
              <AssetRow
                label={t.cryptoGain}
                value={assets.cryptoUnrealizedGain}
                onEdit={() => openAssetEdit(t.cryptoGain, assets.cryptoUnrealizedGain, 'cryptoUnrealizedGain', true)}
                formatCurrency={formatCurrency}
              />
              <AssetRow
                label={t.cryptoTaxRate}
                value={assets.cryptoTaxRate}
                onEdit={() => openAssetEdit(t.cryptoTaxRate, assets.cryptoTaxRate, 'cryptoTaxRate')}
                formatCurrency={(v) => fmtPct(v, 2)}
                icon={<Percent size={12} className="text-[var(--text-2)]" />}
              />
              <LatentTaxLine
                amount={cryptoTaxOnGain}
                liabilityLabel={t.cryptoTaxLabel}
                benefitLabel={t.cryptoTaxShieldLabel}
                formatCurrency={formatCurrency}
              />
              <div className="flex justify-between py-3 text-[14px] font-semibold text-[var(--text-1)]">
                <span>{t.netCrypto}</span>
                <span className="font-mono text-[var(--positive)]">{formatCurrency(netCrypto)}</span>
              </div>
            </div>
          </Card>

          {/* Total Equity Hero — flat panel set apart by a brass hairline */}
          <div
            className="relative p-6 md:p-8 rounded-[8px] border overflow-hidden"
            style={{
              background: 'var(--bg-3)',
              borderColor: 'var(--brass-dim)',
            }}
          >
            <div className="relative z-10 space-y-6 md:space-y-8">
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--text-2)' }}>
                  {t.trueNetEquity}
                </div>
                <FitText
                  className="font-mono font-medium tracking-[-0.03em] leading-none tabular-nums"
                  style={{
                    fontSize: 'clamp(36px, 5vw, 56px)',
                    color: 'var(--text-1)',
                  }}
                >
                  {formatCurrency(netWorth)}
                </FitText>
              </div>
              <div className="space-y-3 text-[13px] border-t pt-5 md:pt-6" style={{ borderColor: 'var(--rule)' }}>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-2)' }}>{t.grossAssets}</span>
                  <span className="font-semibold tabular-nums" style={{ color: 'var(--text-1)' }}>
                    {formatCurrency(assets.portfolio + assets.crypto + myValue + assets.bsu + sumSavings(assets) + assets.bufferAccount + readCompaniesSummary(assets.companies).value)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-2)' }}>{t.liabilities}</span>
                  <span
                    className="font-semibold tabular-nums"
                    style={{ color: liabilitiesTotal >= 0 ? 'var(--negative)' : 'var(--positive)' }}
                  >
                    {liabilitiesTotal >= 0 ? '−' : '+'}{formatCurrency(Math.abs(liabilitiesTotal))}
                  </span>
                </div>
                <EquityCompositionBar netWorth={netWorth} totalDebt={totalDebt} studentDebt={studentDebt} />
              </div>
            </div>
            <ArrowUpRight size={100} className="absolute -top-4 -right-4" style={{ color: 'var(--brass-dim)', opacity: 0.5 }} />
          </div>
        </div>
      </div>

      {hist.isLive && <HoldingsCard onImport={() => openHoldingsImport()} />}

      {/* Savings-target split + wealth tax, paired so neither stretches across the
          full width on a wide screen. Falls back to a single column when only one
          of them renders (history view, or a non-Norwegian region). */}
      <div className={`grid grid-cols-1 gap-4 md:gap-6 items-stretch ${
        hist.isLive && region === 'no' ? 'lg:grid-cols-2' : 'lg:grid-cols-1'}`}>
        {/* Where the savings target goes. Live only: a past month's plan is not
            recorded, and creating expenses from a historical view makes no sense. */}
        {hist.isLive && <SavingsAllocationPanel />}

        {/* Wealth tax (formuesskatt) — Norway only */}
        {region === 'no' && (
        <Card padding="none" className="p-5 md:p-7 flex flex-col">
          <div className="flex items-baseline justify-between gap-3 flex-wrap pb-4 border-b border-[var(--border)]">
            <SectionLabel as="h2">{t.wealthTax.title}</SectionLabel>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>{taxYear}</span>
          </div>
          <div className="mt-5 flex items-end justify-between gap-4 flex-wrap">
            <div>
              <div
                className="font-mono font-medium tabular-nums leading-none"
                style={{ fontSize: 'clamp(28px, 4vw, 40px)', color: wealthTax.tax > 0 ? 'var(--negative)' : 'var(--text-1)' }}
              >
                {formatCurrency(Math.round(wealthTax.tax))}
              </div>
              <div className="text-[12px] mt-1.5" style={{ color: 'var(--text-2)' }}>{wealthTax.couple ? t.wealthTax.perYearYours : t.wealthTax.perYear}</div>
            </div>
            {wealthTax.tax > 0 && (
              <span
                className="text-[12px] font-semibold tabular-nums px-2.5 h-7 inline-flex items-center rounded-[6px]"
                style={{ background: 'var(--surface-3)', color: 'var(--text-2)' }}
              >
                {fmtPct(wealthTax.effectiveRatePct, 2)}
              </span>
            )}
          </div>
          <div className="mt-5 space-y-2.5 text-[13px] border-t pt-4 border-[var(--border)]">
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-2)' }}>{wealthTax.couple ? t.wealthTax.yourWealth : t.wealthTax.taxableWealth}</span>
              <span className="font-semibold tabular-nums" style={{ color: 'var(--text-1)' }}>{formatCurrency(Math.round(wealthTax.couple?.ownNetWealth ?? wealthTax.netWealth))}</span>
            </div>
            {wealthTax.couple && (
              <div className="flex justify-between gap-3">
                <span style={{ color: 'var(--text-2)' }}>{wealthTax.couple.assumed ? t.wealthTax.spouseWealthAssumed : t.wealthTax.spouseWealth}</span>
                <span className="font-semibold tabular-nums whitespace-nowrap" style={{ color: 'var(--text-1)' }}>{formatCurrency(Math.round(wealthTax.couple.spouseNetWealth))}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-2)' }}>{wealthTax.couple ? t.wealthTax.bunnfradragCouple : t.wealthTax.bunnfradrag}</span>
              <span className="tabular-nums" style={{ color: 'var(--text-2)' }}>−{formatCurrency(wealthTax.bunnfradrag)}</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-2)' }}>{t.wealthTax.taxedSlice}</span>
              <span className="font-semibold tabular-nums" style={{ color: 'var(--text-1)' }}>{formatCurrency(Math.round(wealthTax.taxableBase))}</span>
            </div>
            {wealthTax.couple && (
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-2)' }}>{t.wealthTax.coupleTax}</span>
                <span className="font-semibold tabular-nums" style={{ color: 'var(--text-1)' }}>{formatCurrency(Math.round(wealthTax.couple.tax))}</span>
              </div>
            )}
          </div>
          <SpouseAssumedNote className="text-[12px] leading-[1.5] pt-4" style={{ color: 'var(--warning)' }} />
          <p className="text-[11px] leading-[1.5] mt-auto pt-4" style={{ color: 'var(--text-3)' }}>
            {t.wealthTax.note.replace('{threshold}', String(wealthTaxParams(taxYear).primaryHomeHighThreshold / 1_000_000))}
            {' '}{wealthTax.couple ? t.wealthTax.noteCouple : t.wealthTax.noteSingle}
            {foreignWealth > 0 && ` ${t.foreignPension.wealthNote}`}
          </p>
        </Card>
        )}
      </div>

      {/* Allocation snapshot + liquidity split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6 items-stretch">
        <Card padding="none" className="p-5 md:p-7 flex flex-col">
          <div className="pb-4 border-b border-[var(--border)]">
            <SectionLabel as="h2">{t.charts.allocationTitle}</SectionLabel>
            <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{t.charts.allocationSub}</p>
          </div>
          <div className="flex-1 min-h-[260px] w-full mt-4">
            <Suspense fallback={<ChartSkeleton />}>
              <AllocationDonut stocks={netInvestment} house={houseEquity} cash={cashTotal} crypto={netCrypto} pension={pensionTotal} />
            </Suspense>
          </div>
        </Card>
        <Card padding="none" className="p-5 md:p-7 flex flex-col">
          <div className="pb-4 border-b border-[var(--border)]">
            <SectionLabel as="h2">{t.charts.liquidLockedTitle}</SectionLabel>
            <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{t.charts.liquidLockedSub}</p>
          </div>
          <div className="flex-1 flex flex-col justify-center mt-6">
            <Suspense fallback={<ChartSkeleton />}>
              <LiquidLockedBar liquid={liquidWealth} locked={lockedWealth} />
            </Suspense>
          </div>
        </Card>
      </div>

      {/* Debt (non-mortgage) — a live editor/planner, so it has no historical
          view; hide it in the time machine instead of showing today's debts. */}
      {/* Shown for every month, with the rows resolved for the one on screen: a
          recorded month reads its snapshot, a projected one its amortized
          balances. Watching a debt fall is half the point of looking forward. */}
      <DebtSection debts={debts} fixedExpenses={fixedExpenses} readOnly={!hist.isLive} />

      {/* Mortgage payoff over time */}
      <Card padding="none" className="p-5 md:p-7 space-y-4">
        <div className="pb-4 border-b border-[var(--border)]">
          <SectionLabel as="h2">{t.charts.debtPayoffTitle}</SectionLabel>
          <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{t.charts.debtPayoffSub}</p>
        </div>
        <div className="h-[300px] md:h-[340px] w-full">
          <Suspense fallback={<ChartSkeleton />}>
            <DebtPayoffChart balances={mortgageBalances} startYear={projectionStartYear} nonMortgageDebt={totalDebt} />
          </Suspense>
        </div>
      </Card>

      {/* Net-worth composition over time */}
      <Card padding="none" className="p-5 md:p-7 space-y-4">
        <div className="pb-4 border-b border-[var(--border)]">
          <SectionLabel as="h2">{t.charts.compositionTitle}</SectionLabel>
          <p className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>{t.charts.compositionSub}</p>
        </div>
        <div className="h-[260px] md:h-[300px] w-full">
          <Suspense fallback={<ChartSkeleton />}><NetWorthCompositionChart /></Suspense>
        </div>
        <EquityHistoryTable />
      </Card>

      {/* Per-account savings history (renders only when ≥2 months recorded) */}
      <Suspense fallback={null}><SavingsHistoryChart /></Suspense>

      {/* Growth Projection */}
      <Card data-tour="growth-projection" padding="none" className="p-5 md:p-7 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-[var(--border)]">
          <div className="flex items-center gap-2">
            <TrendingUp size={14} strokeWidth={2} className="text-[var(--text-2)]" />
            <SectionLabel as="h2">{t.growthProjection}</SectionLabel>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono flex-wrap" style={{ color: 'var(--text-2)' }}>
            <RateChip label={t.bucketStocks} value={projGrowthReturn} onClick={() => editRate(t.settings.growthReturnRate, growthReturnRate, setGrowthReturnRate)} />
            <RateChip label={t.bucketHouse} value={projHouseGrowth} onClick={() => editRate(t.settings.houseGrowthRate, houseGrowthRate, setHouseGrowthRate)} />
            <RateChip label={t.bucketCash} value={cashGrowthRate} onClick={() => editRate(t.settings.cashGrowthRate, cashGrowthRate, setCashGrowthRate)} />
            <RateChip label={t.bucketCrypto} value={cryptoGrowthRate} onClick={() => editRate(t.settings.cryptoGrowthRate, cryptoGrowthRate, setCryptoGrowthRate)} />
            <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={restoreGrowthRateDefaults} />
          </div>
        </div>
        {assumptionsNotRecorded && (
          <p className="text-[11px] -mt-2" style={{ color: 'var(--text-3)' }}>
            {t.assetPage.assumptionsNotRecorded}
          </p>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-[13px]">
          <div>
            <SectionLabel className="mb-1">{t.assetPage.now}</SectionLabel>
            <div className="font-mono font-semibold text-[var(--text-1)]">{formatCurrency(projectionData[0]?.total ?? netWorth)}</div>
          </div>
          <div>
            <SectionLabel className="mb-1">{t.assetPage.inFiveYears}</SectionLabel>
            <div className="font-mono font-semibold text-[var(--positive)]">
              {formatCurrency(projectionData[5]?.total ?? 0)}
            </div>
          </div>
          <div>
            <SectionLabel className="mb-1">{t.assetPage.inFifteenYears}</SectionLabel>
            <div className="font-mono font-semibold text-[var(--positive)]">
              {formatCurrency(projectionData[15]?.total ?? 0)}
            </div>
          </div>
        </div>

        <div className="h-[260px] md:h-[320px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={projectionData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              {/* Stacked area fills — flat (no fade), one role hue per bucket:
                  stocks=forest, house=teal, cash=slate, crypto=rust. */}
              <defs>
                <linearGradient id="stocksGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART.forest} stopOpacity={0.92} />
                  <stop offset="100%" stopColor={CHART.forest} stopOpacity={0.92} />
                </linearGradient>
                <linearGradient id="cryptoGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART.rust} stopOpacity={0.85} />
                  <stop offset="100%" stopColor={CHART.rust} stopOpacity={0.85} />
                </linearGradient>
                <linearGradient id="cashGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART.slate} stopOpacity={0.8} />
                  <stop offset="100%" stopColor={CHART.slate} stopOpacity={0.8} />
                </linearGradient>
                <linearGradient id="houseGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART.teal} stopOpacity={0.85} />
                  <stop offset="100%" stopColor={CHART.teal} stopOpacity={0.85} />
                </linearGradient>
                <linearGradient id="companiesGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART.brass} stopOpacity={0.8} />
                  <stop offset="100%" stopColor={CHART.brass} stopOpacity={0.8} />
                </linearGradient>
              </defs>
              <CartesianGrid {...GRID_PROPS} />
              <XAxis dataKey="year" {...AXIS_PROPS} />
              <YAxis tickFormatter={formatAxisInt} {...AXIS_PROPS_Y} width={52} />
              <Tooltip content={<ChartTooltip />} />
              <Area isAnimationActive={!reduced} hide={hiddenBuckets.has('house')} type="monotone" dataKey="house" stackId="1" name={t.bucketHouse} stroke={CHART.teal} fill="url(#houseGrad)" />
              {readCompaniesSummary(assets.companies).value !== 0 && (
                <Area isAnimationActive={!reduced} hide={hiddenBuckets.has('companies')} type="monotone" dataKey="companies" stackId="1" name={t.bucketCompanies} stroke={CHART.brass} fill="url(#companiesGrad)" />
              )}
              <Area isAnimationActive={!reduced} hide={hiddenBuckets.has('cash')} type="monotone" dataKey="cash" stackId="1" name={t.bucketCash} stroke={CHART.slate} fill="url(#cashGrad)" />
              <Area isAnimationActive={!reduced} hide={hiddenBuckets.has('crypto')} type="monotone" dataKey="crypto" stackId="1" name={t.bucketCrypto} stroke={CHART.rust} fill="url(#cryptoGrad)" />
              <Area isAnimationActive={!reduced} hide={hiddenBuckets.has('stocks')} type="monotone" dataKey="stocks" stackId="1" name={t.bucketStocks} stroke={CHART.forestLight} fill="url(#stocksGrad)" />
              {/* The plotted total is net of all debt, so it can sit below the stack top
                  when there is consumer debt. The band wraps this line, not the stack:
                  a light fill plus dashed bear/bull edges so the lower half stays
                  readable over the near-opaque stack. */}
              <Area hide={hiddenBuckets.has('band')} type="monotone" dataKey="band" name={t.forecastPage.band} stroke="none" fill="var(--accent)" fillOpacity={0.09} isAnimationActive={!reduced} activeDot={false} legendType="none" />
              <Area hide={hiddenBuckets.has('band')} type="monotone" dataKey={(p: { band: [number, number] }) => p.band[0]} stroke="var(--accent)" strokeOpacity={0.6} strokeWidth={1.25} strokeDasharray="4 3" fill="none" isAnimationActive={!reduced} activeDot={false} legendType="none" tooltipType="none" />
              <Area hide={hiddenBuckets.has('band')} type="monotone" dataKey={(p: { band: [number, number] }) => p.band[1]} stroke="var(--accent)" strokeOpacity={0.6} strokeWidth={1.25} strokeDasharray="4 3" fill="none" isAnimationActive={!reduced} activeDot={false} legendType="none" tooltipType="none" />
              <Area hide={hiddenBuckets.has('total')} type="monotone" dataKey="total" name={t.assetPage.projectionTotal} stroke="var(--text-1)" strokeWidth={1.75} fill="none" isAnimationActive={!reduced} legendType="none" />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px]" style={{ color: 'var(--text-2)' }}>
          {projectionBuckets.map(b => {
            const off = hiddenBuckets.has(b.key);
            return (
              <button
                key={b.key}
                type="button"
                onClick={() => toggleBucket(b.key)}
                aria-pressed={!off}
                className="flex items-center gap-1.5 transition-opacity hover:opacity-100"
                style={{ opacity: off ? 0.4 : 1 }}
              >
                <span className="w-2.5 h-2.5 rounded-sm" style={{ background: b.color, opacity: b.swatchOpacity }} />
                <span style={off ? { textDecoration: 'line-through' } : undefined}>{b.label}</span>
              </button>
            );
          })}
        </div>

        <p className="text-[11px]" style={{ color: 'var(--text-2)' }}>
          {t.assetPage.projectionNotePre}{formatCurrency(annualSavings)}{t.assetPage.projectionNotePost}
        </p>
      </Card>

      {modal && (
        <EditModal
          {...modal}
          onSave={(vals, changed) => modal.onSave(vals, changed, { assets: liveAssets, pension: livePension })}
          onCancel={closeModal}
        />
      )}
      {holdingsImport && (
        <Suspense fallback={null}>
          <HoldingsImportModal
            key={holdingsImport.seq}
            onClose={() => setHoldingsImport(null)}
            initial={holdingsImport.initial}
            initialError={holdingsImport.error}
            waiting={holdingsImport.waiting}
          />
        </Suspense>
      )}
      {pendingSavingsDelete && (
        <ConfirmModal
          title={t.confirmDelete}
          message={t.confirmDeleteSavingsMsg}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={() => { removeSavingsAccount(pendingSavingsDelete); setPendingSavingsDelete(null); }}
          onCancel={() => setPendingSavingsDelete(null)}
        />
      )}
      {confirmBsuUsed && (
        <ConfirmModal
          title={t.assetPage.bsuUsedConfirmTitle}
          message={t.assetPage.bsuUsedConfirmMsg}
          confirmLabel={t.assetPage.bsuUsedConfirm}
          cancelLabel={t.cancel}
          danger={false}
          onConfirm={() => { setBsuUsed(true); setConfirmBsuUsed(false); }}
          onCancel={() => setConfirmBsuUsed(false)}
        />
      )}
    </div>
    </>
  );
};

function ShareNote({ label, value }: { label: string; value: string }) {
  return <span className="text-[11px] font-normal text-[var(--text-3)] whitespace-nowrap">· {label} {value}</span>;
}

interface AssetRowProps {
  label: string;
  value: number;
  onEdit?: () => void;
  formatCurrency: (v: number) => string;
  isNegative?: boolean;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
}

function AssetRow({ label, value, onEdit, formatCurrency, isNegative, icon, badge }: AssetRowProps) {
  return (
    <div
      role="presentation"
      className={`flex justify-between items-center gap-2 group py-3.5 border-b border-[var(--border)] last:border-0 ${onEdit ? 'cursor-pointer' : ''}`}
      onClick={onEdit}
    >
      <span className={`text-[13px] font-medium flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0 [overflow-wrap:anywhere] ${onEdit ? 'text-[var(--text-1)]' : 'text-[var(--text-2)]'}`}>
        {icon}
        {label}
        {badge}
      </span>
      <div className="flex items-center gap-2 shrink-0">
        {onEdit ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onEdit(); }}
            className="inline-flex items-center gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg-raised)] px-2.5 py-1.5 group-hover:border-[var(--brass-dim)] group-hover:bg-[var(--bg-elev)] transition-colors"
          >
            <span className={`text-[13px] font-mono font-medium whitespace-nowrap ${isNegative ? 'text-[var(--negative)]' : 'text-[var(--text-1)]'}`}>
              {isNegative ? '−' : ''}{formatCurrency(value)}
            </span>
            <Edit2 size={12} className="text-[var(--text-3)] shrink-0" />
          </button>
        ) : (
          <span className={`text-[13px] font-mono font-medium whitespace-nowrap ${isNegative ? 'text-[var(--negative)]' : 'text-[var(--text-2)]'}`}>
            {isNegative ? '−' : ''}{formatCurrency(value)}
          </span>
        )}
      </div>
    </div>
  );
}

// A single named savings account: click name/value to edit, trash to remove.
function SavingsAccountRow({
  account,
  formatCurrency,
  onEdit,
  onRemove,
  removeLabel,
  badge,
}: {
  account: SavingsAccount;
  formatCurrency: (v: number) => string;
  onEdit: () => void;
  onRemove: () => void;
  removeLabel: string;
  badge?: React.ReactNode;
}) {
  return (
    <div className="flex justify-between items-center group py-3.5 border-b border-[var(--border)] last:border-0">
      <span className="flex items-center gap-1.5 mr-4 flex-1 min-w-0">
        <button
          type="button"
          onClick={onEdit}
          className="text-[13px] font-medium text-[var(--text-1)] truncate text-left min-w-0"
        >
          {account.name}
        </button>
        {badge}
      </span>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onEdit}
          aria-label={`edit ${account.name}`}
          className="inline-flex items-center gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg-raised)] px-2.5 py-1.5 group-hover:border-[var(--brass-dim)] group-hover:bg-[var(--bg-elev)] transition-colors"
        >
          <span className="text-[13px] font-mono font-medium text-[var(--text-1)] whitespace-nowrap">{formatCurrency(account.balance)}</span>
          <Edit2 size={12} className="text-[var(--text-3)] shrink-0" />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="text-[var(--text-2)] hover:text-[var(--negative)] row-action shrink-0"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

function RateChip({ label, value, onClick }: { label: string; value: number; onClick: () => void }) {
  const { fmtPct } = usePct();
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-[4px] border transition-colors"
      style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}
      onMouseEnter={e => { e.currentTarget.style.color = 'var(--accent)'; e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--accent) 35%, transparent)'; }}
      onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-2)'; e.currentTarget.style.borderColor = 'var(--border)'; }}
    >
      <span>{label}</span>
      <span className="font-semibold tabular-nums">{fmtPct(value)}</span>
      <Edit2 size={9} strokeWidth={2.5} />
    </button>
  );
}

// Latent tax line that flips between a liability (gain → money owed on sale, red,
// "−") and a benefit (unrealized loss → deductible tax shield, green, "+").
function LatentTaxLine({
  amount,
  liabilityLabel,
  benefitLabel,
  formatCurrency,
  note,
}: {
  amount: number;
  liabilityLabel: string;
  benefitLabel: string;
  formatCurrency: (v: number) => string;
  /** Sub-line explaining an adjustment behind the figure (skjermingsfradrag). */
  note?: string;
}) {
  const benefit = amount < 0;
  // Shielding can cancel the liability exactly; a signed zero ("−0,00 kr") reads
  // as an error, so zero carries no sign and no red/green.
  const zero = Math.round(amount * 100) === 0;
  return (
    <div className="py-3.5 border-t border-[var(--border)] mt-1">
      <div
        className="flex justify-between gap-3 text-[12px] font-medium"
        style={{ color: zero ? 'var(--text-2)' : benefit ? 'var(--positive)' : 'var(--negative)' }}
      >
        <span className="min-w-0">{benefit ? benefitLabel : liabilityLabel}</span>
        <span className="font-mono shrink-0">{zero ? '' : benefit ? '+' : '−'}{formatCurrency(Math.abs(amount))}</span>
      </div>
      {note && <div className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>{note}</div>}
    </div>
  );
}

export default AssetPage;
