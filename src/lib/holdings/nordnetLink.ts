// One-click Nordnet import ("Send til Headroom" bookmark).
//
// The bookmark runs on nordnet.no with the user's own login. It reads the same
// JSON the Nordnet site itself uses (/api/2/accounts, …/positions, …/info: read
// calls only), packs a compact summary, and opens this Headroom at
// /assets#holdings-import=<base64>. The data travels in the URL fragment, which
// the browser never sends to a server. Headroom decodes it, shows the import
// preview, and nothing is saved until the user confirms.
//
// For an aksjesparekonto it also reads the net deposits from the return graph
// Nordnet's own account page shows (api.prod.nntech.io, with a short-lived
// token from /nnxapi/authorization/v1/tokens, as the page gets it). The token
// stays on nordnet.no; only the amount goes to Headroom. When this read fails,
// the import goes on without it.
//
// This is not a public Nordnet API, so it can change without notice; the CSV
// import is the fallback.
import { defaultTarget, MAX_ACCOUNTS, MAX_HOLDINGS, sanitizeHoldingsAccount, type Holding, type HoldingKind, type HoldingsAccount, type HoldingsImport } from './model';

export const HOLDINGS_IMPORT_HASH = 'holdings-import=';

/**
 * Raise this whenever the bookmark's code changes, so an import from an older
 * bookmark asks the user to make a new one. A test holds a fingerprint of the
 * code per version and fails when the code changes without a new version.
 */
export const BOOKMARK_VERSION = 2;

/** Messages the bookmark shows on nordnet.no (alert boxes). */
export interface BookmarkletMessages {
  notNordnet: string;
  failed: string;
  /** Nordnet's JSON no longer has the shape the bookmark reads. */
  changed: string;
}

/**
 * The bookmark's `javascript:` URL. `target` is where Headroom opens, e.g.
 * `https://headroom.example/assets`. The script is a string, not a compiled
 * function, so a build step can't rename what it relies on.
 */
export function buildNordnetBookmarklet(target: string, msg: BookmarkletMessages): string {
  const src = `(async()=>{` +
    `if(!/(^|\\.)nordnet\\.(no|se|dk|fi)$/.test(location.hostname)){alert(${JSON.stringify(msg.notNordnet)});return}` +
    // Shape checks: when Nordnet changes its JSON, `ok` throws Z and the user
    // sees `changed` instead of Headroom getting empty or wrong figures.
    `const Z={},ok=c=>{if(!c)throw Z};` +
    `try{` +
    `const H={'client-id':'NEXT',accept:'application/json'};` +
    `const g=async u=>{const r=await fetch('/api/2/'+u,{headers:H,credentials:'include'});if(r.status===204)return[];if(!r.ok)throw new Error('HTTP '+r.status);return r.json()};` +
    `const A=await g('accounts');ok(Array.isArray(A)&&A.every(a=>a&&a.accid!=null&&a.accno!=null));const acc=[];` +
    // Net deposits (cNF: cumulative net flow) of an aksjesparekonto, or undefined.
    `const P=(u,b,h)=>fetch(u,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(b),credentials:'include'}).then(r=>r.json());` +
    `const D=async a=>{if(a.type!=='Aksjesparekonto'||!a.account_id)return;try{` +
    `const T=(await P('/nnxapi/authorization/v1/tokens',{})).jwt;` +
    `const L=(await P('https://api.prod.nntech.io/holdings/historical-returns/v2/own-capital/graph',{accountIds:[a.account_id],fromDate:'1970-01-01',toDate:new Date().toISOString().slice(0,10)},{authorization:'Bearer '+T})).returns;` +
    `const l=L[L.length-1];return typeof l.cNF==='number'?l.cNF:undefined}catch{return}};` +
    `for(const a of A){` +
    `const p=await g('accounts/'+a.accid+'/positions'),I=await g('accounts/'+a.accid+'/info');` +
    `ok(Array.isArray(p)&&Array.isArray(I)&&p.every(x=>x&&x.market_value_acc&&typeof x.market_value_acc.value==='number'));const i=I[0]||{};` +
    `acc.push({id:String(a.accno),type:a.type||'',name:a.alias||'',dep:await D(a),cash:i.account_sum?i.account_sum.value:0,` +
    `pos:p.map(x=>{const n=x.instrument||{};return{n:n.name,i:n.isin_code,g:n.instrument_group_type,c:n.currency,` +
    `q:x.qty,p:x.main_market_price&&x.main_market_price.value,a:x.acq_price&&x.acq_price.value,` +
    `v:x.market_value_acc.value,k:x.acq_price_acc&&x.acq_price_acc.value*x.qty,f:n.management_fee}})})` +
    `}` +
    `const d=btoa(unescape(encodeURIComponent(JSON.stringify({v:1,bv:${BOOKMARK_VERSION},src:'nordnet',acc}))));` +
    // Safari (and Chrome after a slow fetch) blocks a popup that is not tied to
    // the click; then open Headroom in this tab instead.
    `const u=${JSON.stringify(target)}+'#${HOLDINGS_IMPORT_HASH}'+d;if(!window.open(u,'_blank'))location.href=u` +
    `}catch(e){alert(e===Z?${JSON.stringify(msg.changed)}:${JSON.stringify(msg.failed)}+' ('+e.message+')')}})()`;
  return `javascript:${encodeURIComponent(src)}`;
}

const KIND_BY_GROUP: Record<string, HoldingKind> = { FND: 'fund', ETF: 'fund', EQ: 'stock' };
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * What a bookmark link gives: the import, `'changed'` when the payload is
 * readable but has positions without a value (Nordnet changed its JSON, or an
 * old bookmark read it), or null when the link can't be read at all.
 */
export type NordnetLinkResult = HoldingsImport | 'changed' | null;

/** Decode the fragment payload. See {@link NordnetLinkResult}. */
export function decodeNordnetLinkPayload(encoded: string): NordnetLinkResult {
  let raw: unknown;
  try {
    const bin = atob(decodeURIComponent(encoded));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    raw = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch {
    return null;
  }
  return parseNordnetLinkPayload(raw);
}

/**
 * Map the bookmark's compact JSON to an import. Hostile input: every field is
 * checked. A position without a value fails the whole link rather than being
 * dropped, so a change on Nordnet's side can't import a wrong total.
 */
export function parseNordnetLinkPayload(raw: unknown): NordnetLinkResult {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || r.src !== 'nordnet' || !Array.isArray(r.acc)) return null;
  // Never cut data: a shorter list would write a total that is too low.
  if (r.acc.length > MAX_ACCOUNTS) return null;
  const accounts: HoldingsAccount[] = [];
  for (const a of r.acc) {
    if (!a || typeof a !== 'object') continue;
    const ar = a as Record<string, unknown>;
    const type = str(ar.type) ?? '';
    const holdings: Holding[] = [];
    if (!Array.isArray(ar.pos)) return 'changed';
    if (ar.pos.length > MAX_HOLDINGS) return null;
    for (const p of ar.pos) {
      if (!p || typeof p !== 'object') return 'changed';
      const pr = p as Record<string, unknown>;
      const value = num(pr.v);
      if (value === undefined) return 'changed';
      const h: Holding = {
        name: str(pr.n) ?? '',
        kind: KIND_BY_GROUP[str(pr.g) ?? ''] ?? 'other',
        value,
        cost: num(pr.k) ?? value,
      };
      const isin = str(pr.i); if (isin) h.isin = isin;
      const currency = str(pr.c); if (currency) h.currency = currency;
      const q = num(pr.q); if (q !== undefined) h.quantity = q;
      const last = num(pr.p); if (last !== undefined) h.lastPrice = last;
      const avg = num(pr.a); if (avg !== undefined) h.avgPrice = avg;
      const fee = num(pr.f); if (fee !== undefined) h.feePct = fee;
      holdings.push(h);
    }
    const cash = num(ar.cash);
    if (cash !== undefined && Math.abs(cash) >= 0.5) holdings.push({ name: '', kind: 'cash', value: cash, cost: cash });
    const name = str(ar.name);
    const acc = sanitizeHoldingsAccount({
      id: typeof ar.id === 'number' ? String(ar.id) : str(ar.id) ?? '', type, name, target: defaultTarget(type, name), holdings, netDeposits: num(ar.dep),
    });
    if (acc) accounts.push(acc);
  }
  const bv = num(r.bv);
  return accounts.length > 0 ? { provider: 'nordnet', accounts, bookmarkVersion: bv !== undefined && bv > 0 ? Math.floor(bv) : 0 } : null;
}
