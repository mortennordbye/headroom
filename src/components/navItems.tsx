import type { PersistedKey } from '../lib/payloadRegistry';
import {
  LayoutDashboard,
  Banknote,
  Wallet,
  Gem,
  House,
  TrendingUp,
  Briefcase,
  Building2,
  Receipt,
  CalendarRange,
  Settings as SettingsIcon,
  type LucideIcon,
} from 'lucide-react';

/** Settings is always shown so there's always a way back to the visibility toggles. */
export const ALWAYS_VISIBLE_NAV = '/settings';

/** Routes surfaced inside the "Mer" sheet on mobile (everything past the 4 primary tabs).
 *  The nested routes (/pension, /companies, /employer-cost, /year) aren't listed here — they're reached
 *  via their parent's sub-tab strip. */
export const MORE_ROUTES = ['/forecast', '/bolig', '/settings'];

export interface NavItem {
  path: string;
  /** key into t.nav */
  key: 'dashboard' | 'budget' | 'assets' | 'salary' | 'forecast' | 'pension' | 'employerCost' | 'year' | 'loan' | 'settings' | 'companies';
  /** Rendered at each site's own size (desktop tab, mobile tab, "Mer" sheet). */
  icon: LucideIcon;
}

/** Canonical, ordered nav list — the source of truth for every route's icon + label.
 *  The top nav renders one tab per NAV_GROUP (below); NAV_ITEMS still drives the mobile
 *  "Mer" sheet and per-route label lookups. */
export const NAV_ITEMS: NavItem[] = [
  { path: '/', key: 'dashboard', icon: LayoutDashboard },
  { path: '/salary', key: 'salary', icon: Banknote },
  { path: '/budget', key: 'budget', icon: Wallet },
  { path: '/assets', key: 'assets', icon: Gem },
  { path: '/bolig', key: 'loan', icon: House },
  { path: '/pension', key: 'pension', icon: Briefcase },
  { path: '/companies', key: 'companies', icon: Building2 },
  { path: '/forecast', key: 'forecast', icon: TrendingUp },
  { path: '/employer-cost', key: 'employerCost', icon: Receipt },
  { path: '/year', key: 'year', icon: CalendarRange },
  { path: '/settings', key: 'settings', icon: SettingsIcon },
];

/** The icon for a route, via NAV_ITEMS. */
export function navIconForPath(pathname: string): LucideIcon | undefined {
  return NAV_ITEMS.find(i => i.path === pathname)?.icon;
}

/** A top-level nav tab that may fold sibling routes into an in-page sub-tab strip. */
export interface NavGroup {
  /** Route the top-level tab points at (the group's first child). */
  primary: string;
  /** key into t.nav for the top-level tab label. */
  key: NavItem['key'];
  /** Ordered child routes; length 1 = a plain tab with no sub-tab strip. */
  children: string[];
}

/** The 7 top-level tabs. Three small pages fold in as sub-tabs of a related parent. */
export const NAV_GROUPS: NavGroup[] = [
  { primary: '/', key: 'dashboard', children: ['/', '/year'] },
  { primary: '/salary', key: 'salary', children: ['/salary', '/employer-cost'] },
  { primary: '/budget', key: 'budget', children: ['/budget'] },
  { primary: '/assets', key: 'assets', children: ['/assets', '/pension', '/companies'] },
  { primary: '/bolig', key: 'loan', children: ['/bolig'] },
  { primary: '/forecast', key: 'forecast', children: ['/forecast'] },
  { primary: '/settings', key: 'settings', children: ['/settings'] },
];

/** The group owning a route (matched against child paths), or undefined if none. */
export function groupForPath(pathname: string): NavGroup | undefined {
  return NAV_GROUPS.find(g => g.children.includes(pathname));
}

/** Label lookup for a route path, via NAV_ITEMS. */
export function navKeyForPath(pathname: string): NavItem['key'] | undefined {
  return NAV_ITEMS.find(i => i.path === pathname)?.key;
}

/** The page where each persisted field is edited. A field not listed is a setting. */
const PAGE_OF_FIELD: Partial<Record<PersistedKey, NavItem['key']>> = {
  income: 'salary', monthlyIncomes: 'salary', payslips: 'salary', jobs: 'salary', salaries: 'salary',
  bonuses: 'salary', overtime: 'salary', hoursSnapshots: 'salary', billedHours: 'salary', taxCard: 'salary', skatteetaten: 'salary', payday: 'salary',
  fixedExpenses: 'budget', savings: 'budget', savingsMonthOverrides: 'budget', savingsAllocations: 'budget',
  dailyTransactions: 'budget', deletedBankIds: 'budget', deletedBankTombstones: 'budget', accountLabels: 'budget',
  categoryRules: 'budget', labelRules: 'budget', transferRules: 'budget', outlayRules: 'budget',
  categoryBudgets: 'budget', recurringTemplates: 'budget',
  goals: 'dashboard',
  assets: 'assets', debts: 'assets', netWorthHistory: 'assets', netWorthHistoryDeductions: 'assets', balanceSnapshots: 'assets', holdings: 'assets',
  loan: 'loan', housingMode: 'loan', homeowner: 'loan', transition: 'loan', residences: 'loan',
  secondHomeScenarios: 'loan', boligAssumptions: 'loan', capacityOverrides: 'loan',
  pension: 'pension',
  companies: 'companies',
  forecastAssumptions: 'forecast',
  employerCostConfig: 'employerCost', billingConfig: 'employerCost', companyModel: 'employerCost', employerSalaryOverride: 'employerCost',
};

/** The pages (t.nav keys) of some persisted fields, once each, in nav order. */
export function navKeysForFields(fields: readonly string[]): NavItem['key'][] {
  const keys = new Set(fields.map(f => PAGE_OF_FIELD[f as PersistedKey] ?? 'settings'));
  return NAV_ITEMS.map(i => i.key).filter(k => keys.has(k));
}
