// Companies the user owns (Formue → Selskaper): a sole proprietorship (ENK),
// holding and operating companies, other owners, and who owns what. Stored as
// one persisted field; `summarizeCompanies` turns it into what net worth and
// the wealth-tax estimate need.
//
// Value: a company is worth `value` (the user's estimate) or else its
// egenkapital, and only the companies the user owns directly count. A company
// owned by the user's holding is already inside the holding's egenkapital, so
// counting it again would count it twice. An AS is never worth less than 0 to
// its owner (limited liability); an ENK is the owner's own, so a negative ENK
// counts as negative.
//
// Wealth tax: shares in an unlisted company are valued at the company's
// skattemessige formuesverdi per 1 January times the owner's share, then get
// the same verdsettingsrabatt as listed shares (Skatte-ABC «Formue – aksjer»,
// skatteloven § 4-12 andre ledd). `wealthShares` is that value before the
// rabatt, so it adds straight onto the `shares` input of calcWealthTax. An ENK
// counts at the formuesverdi the user types, with no rabatt (simplified). With
// no formuesverdi typed, egenkapital stands in and `taxValueEstimated` is set.
import { coerceNumber } from '../sanitizePayload';
import { isValidOrgnr } from '../validators';

export type CompanyForm = 'AS' | 'ENK' | 'other';
export type CompanyRole = 'holding' | 'operating' | 'property' | 'other';

export const COMPANY_FORMS: CompanyForm[] = ['AS', 'ENK', 'other'];
export const COMPANY_ROLES: CompanyRole[] = ['holding', 'operating', 'property', 'other'];

/** Where a box sits on the board, in board units. */
export interface BoardPos { x: number; y: number }

export interface Company {
  id: string;
  name: string;
  /** Organisation number, 9 digits with a valid check digit. */
  orgnr?: string;
  form: CompanyForm;
  role: CompanyRole;
  /** Egenkapital of the whole company, kr (may be negative). */
  equity?: number;
  /** Årsresultat of the whole company, kr (may be negative). */
  annualResult?: number;
  /** The accounting year `equity` and `annualResult` are from. */
  accountsYear?: number;
  /** Skattemessig formuesverdi of the whole company per 1 January, kr. */
  taxValue?: number;
  /** The user's own estimate of the whole company's value, kr; replaces egenkapital. */
  value?: number;
  /** A planned dividend from the whole company, kr, paid in `dividendMonth`. Not for an ENK. */
  dividend?: number;
  /** The month (YYYY-MM) the planned dividend is paid. */
  dividendMonth?: string;
  /** The user's skjermingsfradrag on their own shares in this company for the dividend's year, kr. */
  shielding?: number;
  /** What the company costs to run each year (accountant, auditor, fees), kr. */
  yearlyCost?: number;
  /** Income from billed hours (Planer, an operating AS). Not for an ENK. */
  hours?: CompanyHours;
  pos?: BoardPos;
}

/** Billed hours in a company: what it sells and what it pays its owner. Every field is optional. */
export interface CompanyHours {
  /** Hourly rate billed, kr. */
  rate?: number;
  /** Weeks with billed work in a year. */
  weeks?: number;
  /** Billed hours in a week; blank = DEFAULT_HOURS_PER_WEEK. */
  hoursPerWeek?: number;
  /** The owner's gross salary from the company, kr a year; blank = the salary page's gross. */
  salary?: number;
  /** Employer pension on the owner's salary, %; blank = DEFAULT_OWNER_PENSION_PCT. */
  pensionPct?: number;
}

/** Another owner (a person or a company outside the user's own). Only a name. */
export interface OtherOwner {
  id: string;
  name: string;
  pos?: BoardPos;
}

/** `owner` owns `pct` % of `company`. `owner` is ME_ID, a company id or another owner's id. */
export interface OwnershipLink {
  owner: string;
  company: string;
  pct: number;
}

export interface CompaniesState {
  companies: Company[];
  others: OtherOwner[];
  links: OwnershipLink[];
  /** Where the user's own box sits on the board. */
  mePos?: BoardPos;
  /** Planned structures: copies to change and compare with today. They change nothing in net worth. */
  plans?: CompanyPlan[];
}

/** A planned structure (Formue → Selskaper → Planer). */
export interface CompanyPlan extends Omit<CompaniesState, 'plans'> {
  id: string;
  name: string;
}

/** The figures net worth and the wealth-tax estimate read, kept on `assets.companies`. */
export interface CompaniesSummary {
  /** The user's direct share of the companies' value, kr. Counts in net worth. */
  value: number;
  /** Formuesverdi of the user's unlisted shares before the rabatt, kr. */
  wealthShares: number;
  /** Formuesverdi of the user's ENK, kr, valued at 100 %. */
  wealthOther: number;
}

export const ME_ID = 'me';
export const MAX_COMPANIES = 20;
export const MAX_OTHER_OWNERS = 20;
const MAX_LINKS = 400;
const MAX_TEXT = 80;
const MAX_ID = 64;
const KR_MAX = 1e12;
const POS_MAX = 100_000;

export const MAX_PLANS = 10;
export const EMPTY_COMPANIES: CompaniesState = { companies: [], others: [], links: [] };
export const EMPTY_COMPANIES_SUMMARY: CompaniesSummary = { value: 0, wealthShares: 0, wealthOther: 0 };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : '');

function kr(v: unknown, min = -KR_MAX): number | undefined {
  const n = coerceNumber(v);
  return n === undefined ? undefined : Math.min(KR_MAX, Math.max(min, n));
}

function pos(v: unknown): BoardPos | undefined {
  if (!isObj(v)) return undefined;
  const x = coerceNumber(v.x);
  const y = coerceNumber(v.y);
  if (x === undefined || y === undefined) return undefined;
  const clamp = (n: number) => Math.min(POS_MAX, Math.max(-POS_MAX, n));
  return { x: clamp(x), y: clamp(y) };
}

function id(v: unknown, used: Set<string>): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().slice(0, MAX_ID);
  if (!s || s === ME_ID || used.has(s)) return null;
  used.add(s);
  return s;
}

function sanitizeCompany(v: unknown, used: Set<string>): Company | null {
  if (!isObj(v)) return null;
  const cid = id(v.id, used);
  if (!cid) return null;
  const c: Company = {
    id: cid,
    name: text(v.name),
    form: COMPANY_FORMS.includes(v.form as CompanyForm) ? (v.form as CompanyForm) : 'AS',
    role: COMPANY_ROLES.includes(v.role as CompanyRole) ? (v.role as CompanyRole) : 'other',
  };
  if (typeof v.orgnr === 'string' && isValidOrgnr(v.orgnr.replace(/\s/g, ''))) c.orgnr = v.orgnr.replace(/\s/g, '');
  const equity = kr(v.equity); if (equity !== undefined) c.equity = equity;
  const result = kr(v.annualResult); if (result !== undefined) c.annualResult = result;
  const year = coerceNumber(v.accountsYear);
  if (year !== undefined && Number.isInteger(year) && year >= 1900 && year <= 2100) c.accountsYear = year;
  const taxValue = kr(v.taxValue, 0); if (taxValue !== undefined) c.taxValue = taxValue;
  const value = kr(v.value, 0); if (value !== undefined) c.value = value;
  const yearlyCost = kr(v.yearlyCost, 0); if (yearlyCost !== undefined) c.yearlyCost = yearlyCost;
  if (c.form !== 'ENK') {
    const dividend = kr(v.dividend, 0); if (dividend !== undefined) c.dividend = dividend;
    if (typeof v.dividendMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v.dividendMonth)) c.dividendMonth = v.dividendMonth;
    const shielding = kr(v.shielding, 0); if (shielding !== undefined) c.shielding = shielding;
    const hours = sanitizeHours(v.hours); if (hours) c.hours = hours;
  }
  const p = pos(v.pos); if (p) c.pos = p;
  return c;
}

const HOURS_MAX: Record<keyof CompanyHours, number> = { rate: 100_000, weeks: 53, hoursPerWeek: 100, salary: KR_MAX, pensionPct: 30 };

function sanitizeHours(v: unknown): CompanyHours | undefined {
  if (!isObj(v)) return undefined;
  const h: CompanyHours = {};
  for (const k of Object.keys(HOURS_MAX) as (keyof CompanyHours)[]) {
    const n = coerceNumber(v[k]);
    if (n !== undefined) h[k] = Math.min(HOURS_MAX[k], Math.max(0, n));
  }
  return Object.keys(h).length > 0 ? h : undefined;
}

function sanitizeOther(v: unknown, used: Set<string>): OtherOwner | null {
  if (!isObj(v)) return null;
  const oid = id(v.id, used);
  if (!oid) return null;
  const o: OtherOwner = { id: oid, name: text(v.name) };
  const p = pos(v.pos); if (p) o.pos = p;
  return o;
}

/** True when `owner` already owns `company`, directly or through other companies. */
function reaches(links: OwnershipLink[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const at = stack.pop()!;
    if (at === to) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const l of links) if (l.owner === at) stack.push(l.company);
  }
  return false;
}

/**
 * Repair a stored companies blob: drop what is malformed, keep what is not.
 * Links are dropped when they point at nothing, repeat an owner–company pair,
 * have a share outside (0, 100], or would make a company own itself through a
 * loop. An ENK is owned by the user alone, 100 %, and owns nothing.
 */
export function sanitizeCompanies(v: unknown): CompaniesState {
  if (!isObj(v)) return structuredClone(EMPTY_COMPANIES);
  const out = sanitizeStructure(v);
  const plans: CompanyPlan[] = [];
  const planIds = new Set<string>();
  for (const p of (Array.isArray(v.plans) ? v.plans : []).slice(0, MAX_PLANS)) {
    if (!isObj(p)) continue;
    const pid = id(p.id, planIds);
    if (pid) plans.push({ id: pid, name: text(p.name), ...sanitizeStructure(p) });
  }
  if (plans.length > 0) out.plans = plans;
  return out;
}

function sanitizeStructure(v: Record<string, unknown>): CompaniesState {
  const used = new Set<string>();
  const companies = (Array.isArray(v.companies) ? v.companies : [])
    .map((c) => sanitizeCompany(c, used))
    .filter((c): c is Company => c !== null)
    .slice(0, MAX_COMPANIES);
  const others = (Array.isArray(v.others) ? v.others : [])
    .map((o) => sanitizeOther(o, used))
    .filter((o): o is OtherOwner => o !== null)
    .slice(0, MAX_OTHER_OWNERS);

  const byId = new Map(companies.map((c) => [c.id, c]));
  const ownerIds = new Set([ME_ID, ...companies.map((c) => c.id), ...others.map((o) => o.id)]);
  const links: OwnershipLink[] = [];
  const pairs = new Set<string>();
  for (const raw of (Array.isArray(v.links) ? v.links : []).slice(0, MAX_LINKS)) {
    if (!isObj(raw) || typeof raw.owner !== 'string' || typeof raw.company !== 'string') continue;
    const target = byId.get(raw.company);
    const pct = coerceNumber(raw.pct);
    if (!target || !ownerIds.has(raw.owner) || raw.owner === raw.company) continue;
    if (pct === undefined || !(pct > 0) || pct > 100) continue;
    if (byId.get(raw.owner)?.form === 'ENK') continue;
    if (target.form === 'ENK' && raw.owner !== ME_ID) continue;
    const key = `${raw.owner}>${raw.company}`;
    if (pairs.has(key)) continue;
    if (byId.has(raw.owner) && reaches(links, raw.company, raw.owner)) continue;
    pairs.add(key);
    links.push({ owner: raw.owner, company: raw.company, pct: target.form === 'ENK' ? 100 : pct });
  }
  for (const c of companies) {
    if (c.form === 'ENK' && !pairs.has(`${ME_ID}>${c.id}`)) links.push({ owner: ME_ID, company: c.id, pct: 100 });
  }

  const out: CompaniesState = { companies, others, links };
  const mePos = pos(v.mePos); if (mePos) out.mePos = mePos;
  return out;
}

/** The company's value to its owners: the user's estimate, else egenkapital. An AS is floored at 0. */
export function companyValue(c: Company): number {
  const v = c.value ?? c.equity ?? 0;
  return c.form === 'ENK' ? v : Math.max(0, v);
}

/** Sum of the owners' shares of a company, %. */
export function ownedPct(state: CompaniesState, companyId: string): number {
  return state.links.filter((l) => l.company === companyId).reduce((s, l) => s + l.pct, 0);
}

/** The share of a company no owner holds yet, % (0 when fully owned or over). A new owner line gets this. */
export function freePct(state: CompaniesState, companyId: string): number {
  const free = 100 - ownedPct(state, companyId);
  return free > 1e-9 ? Math.round(free * 100) / 100 : 0;
}

/** Companies whose owners hold more than 100 % in total. */
export function overOwned(state: CompaniesState): string[] {
  return state.companies.filter((c) => ownedPct(state, c.id) > 100 + 1e-9).map((c) => c.id);
}

export interface DirectHolding {
  company: Company;
  /** The user's share after scaling an over-owned company down to 100 %, %. */
  pct: number;
  /** The user's share of the company's value, kr. */
  value: number;
  /** The user's share of the formuesverdi (before rabatt), kr. */
  taxValue: number;
  /** True when egenkapital stood in for a missing formuesverdi. */
  taxValueEstimated: boolean;
}

/** The companies the user owns directly, with the user's share of each. */
export function directHoldings(state: CompaniesState): DirectHolding[] {
  const byId = new Map(state.companies.map((c) => [c.id, c]));
  const out: DirectHolding[] = [];
  for (const l of state.links) {
    const company = byId.get(l.company);
    if (l.owner !== ME_ID || !company) continue;
    const total = ownedPct(state, company.id);
    const pct = total > 100 ? (l.pct * 100) / total : l.pct;
    const share = pct / 100;
    const taxValueEstimated = company.taxValue === undefined;
    const wholeTax = company.taxValue ?? Math.max(0, company.equity ?? 0);
    out.push({ company, pct, value: share * companyValue(company), taxValue: share * wholeTax, taxValueEstimated });
  }
  return out;
}

/** What net worth and the wealth-tax estimate need from the companies. */
export function summarizeCompanies(state: CompaniesState): CompaniesSummary {
  let value = 0;
  let wealthShares = 0;
  let wealthOther = 0;
  for (const h of directHoldings(state)) {
    value += h.value;
    if (h.company.form === 'ENK') wealthOther += h.taxValue;
    else wealthShares += h.taxValue;
  }
  const r = (n: number) => (Number.isFinite(n) ? Math.round(n) : 0);
  return { value: r(value), wealthShares: r(wealthShares), wealthOther: r(wealthOther) };
}

/** A stored `assets.companies` summary, or zeros when it is missing or malformed. */
export function readCompaniesSummary(v: unknown): CompaniesSummary {
  if (!isObj(v)) return { ...EMPTY_COMPANIES_SUMMARY };
  const n = (x: unknown) => { const k = coerceNumber(x); return k === undefined ? 0 : Math.min(KR_MAX, Math.max(-KR_MAX, k)); };
  return { value: n(v.value), wealthShares: Math.max(0, n(v.wealthShares)), wealthOther: Math.max(0, n(v.wealthOther)) };
}

/** The ownership lines into one company. */
export function ownersOf(state: CompaniesState, companyId: string): OwnershipLink[] {
  return state.links.filter((l) => l.company === companyId);
}

/**
 * Who may get a new ownership line into `companyId`: the user, another
 * company that is not an ENK and that the company does not already own
 * (directly or through others), and other owners. Existing owners are left
 * out. An ENK takes no new owners.
 */
export function possibleOwners(state: CompaniesState, companyId: string): string[] {
  const target = state.companies.find((c) => c.id === companyId);
  if (!target || target.form === 'ENK') return [];
  const taken = new Set(ownersOf(state, companyId).map((l) => l.owner));
  const out: string[] = [];
  if (!taken.has(ME_ID)) out.push(ME_ID);
  for (const c of state.companies) {
    if (c.id === companyId || c.form === 'ENK' || taken.has(c.id)) continue;
    if (reaches(state.links, companyId, c.id)) continue;
    out.push(c.id);
  }
  for (const o of state.others) if (!taken.has(o.id)) out.push(o.id);
  return out;
}

/** Add or change the line `owner` → `company`. A line the rules refuse is dropped. */
export function setOwnership(state: CompaniesState, owner: string, company: string, pct: number): CompaniesState {
  const exists = state.links.some((l) => l.owner === owner && l.company === company);
  const links = exists
    ? state.links.map((l) => (l.owner === owner && l.company === company ? { ...l, pct } : l))
    : [...state.links, { owner, company, pct }];
  return sanitizeCompanies({ ...state, links });
}

/** Remove the line `owner` → `company`. */
export function removeOwnership(state: CompaniesState, owner: string, company: string): CompaniesState {
  return sanitizeCompanies({ ...state, links: state.links.filter((l) => !(l.owner === owner && l.company === company)) });
}

/** Change one company. A change of form to ENK drops its other owners and what it owns. */
export function updateCompany(state: CompaniesState, id: string, patch: Partial<Omit<Company, 'id'>>): CompaniesState {
  return sanitizeCompanies({ ...state, companies: state.companies.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
}

/** Remove a company or another owner, and every line to or from it. */
export function removeBox(state: CompaniesState, id: string): CompaniesState {
  return sanitizeCompanies({
    ...state,
    companies: state.companies.filter((c) => c.id !== id),
    others: state.others.filter((o) => o.id !== id),
    links: state.links.filter((l) => l.owner !== id && l.company !== id),
  });
}

/** The company form for a Brønnøysund organisasjonsform code. */
export function formFromBrreg(code: string): CompanyForm {
  return code === 'AS' ? 'AS' : code === 'ENK' ? 'ENK' : 'other';
}

export const BOARD_COL = 230;
export const BOARD_ROW = 150;

/**
 * A tidy board layout: the user on top, each company one row below its
 * lowest owner, and another owner one row above the highest company it
 * owns. Rows are centred on x = 0, in list order.
 */
export function autoLayout(state: CompaniesState): Record<string, BoardPos> {
  const depth = new Map<string, number>();
  const companyDepth = (id: string, seen = new Set<string>()): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 1; // a loop the sanitizer would have dropped; stay finite
    seen.add(id);
    let d = 1;
    for (const l of ownersOf(state, id)) {
      if (state.companies.some((c) => c.id === l.owner)) d = Math.max(d, companyDepth(l.owner, seen) + 1);
    }
    depth.set(id, d);
    return d;
  };
  const rows = new Map<number, string[]>();
  const put = (row: number, id: string) => rows.set(row, [...(rows.get(row) ?? []), id]);
  put(0, ME_ID);
  for (const c of state.companies) put(companyDepth(c.id), c.id);
  for (const o of state.others) {
    const owned = state.links.filter((l) => l.owner === o.id).map((l) => companyDepth(l.company));
    put(owned.length ? Math.max(0, Math.min(...owned) - 1) : 0, o.id);
  }
  const out: Record<string, BoardPos> = {};
  for (const [row, ids] of rows) {
    ids.forEach((id, i) => { out[id] = { x: (i - (ids.length - 1) / 2) * BOARD_COL, y: row * BOARD_ROW }; });
  }
  return out;
}

/**
 * Every box's place: the saved one, else the auto layout's, moved right one
 * column at a time until it no longer covers a box already placed.
 */
export function boardPositions(state: CompaniesState): Record<string, BoardPos> {
  const auto = autoLayout(state);
  const boxes: { id: string; pos?: BoardPos }[] = [
    { id: ME_ID, pos: state.mePos }, ...state.companies, ...state.others,
  ];
  const out: Record<string, BoardPos> = {};
  const placed: BoardPos[] = [];
  const covers = (p: BoardPos) => placed.some((q) => Math.abs(q.x - p.x) < BOARD_COL * 0.9 && Math.abs(q.y - p.y) < BOARD_ROW * 0.6);
  for (const b of boxes) if (b.pos) { out[b.id] = b.pos; placed.push(b.pos); }
  for (const b of boxes) {
    if (b.pos) continue;
    const p = { ...auto[b.id] };
    for (let i = 0; i < MAX_COMPANIES + MAX_OTHER_OWNERS + 1 && covers(p); i++) p.x += BOARD_COL;
    out[b.id] = p;
    placed.push(p);
  }
  return out;
}

/** Save positions for the boxes named in `pos` (the user's box under ME_ID). */
export function placeBoxes(state: CompaniesState, pos: Record<string, BoardPos>): CompaniesState {
  return sanitizeCompanies({
    ...state,
    mePos: pos[ME_ID] ?? state.mePos,
    companies: state.companies.map((c) => (pos[c.id] ? { ...c, pos: pos[c.id] } : c)),
    others: state.others.map((o) => (pos[o.id] ? { ...o, pos: pos[o.id] } : o)),
  });
}

/**
 * `assets` with `companies` set to the summary of `state`, or without the key
 * when there are no companies and nothing to count. The same object when
 * nothing changes, so a React state update with it is a no-op.
 */
export function withCompaniesSummary<A extends { companies?: CompaniesSummary }>(assets: A, state: CompaniesState): A {
  const next = summarizeCompanies(state);
  const none = state.companies.length === 0 && next.value === 0 && next.wealthShares === 0 && next.wealthOther === 0;
  const cur = assets.companies;
  if (none) {
    if (cur === undefined) return assets;
    const { companies: _old, ...rest } = assets;
    return rest as A;
  }
  if (cur && cur.value === next.value && cur.wealthShares === next.wealthShares && cur.wealthOther === next.wealthOther) return assets;
  return { ...assets, companies: next };
}
