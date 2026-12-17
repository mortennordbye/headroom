// The shared frame of a Headroom bookmarklet ("Headroom: Nordnet",
// "Headroom: Skatteetaten"). The bookmark runs on the provider's site with
// the user's own login, reads the JSON the site itself uses, and opens Headroom
// at `<target>#<hashKey><base64>`. The data travels in the URL fragment, which
// the browser never sends to a server. Headroom reads it with
// `decodeLinkPayload` and shows a review; nothing is saved until the user
// confirms.
//
// Only `body` differs per provider. It runs inside `try`, may call `ok(cond)`
// to say "the site's JSON no longer has the shape we read" (the user then gets
// `changed`), and must define the variables named in `fields`.
//
// The code is a string, not a compiled function, so no build step can rename
// what it relies on. Changing the frame changes every bookmark built on it:
// each provider's fingerprint test then fails, and its version must go up.

/** Messages the bookmark shows on the provider's site (alert boxes). */
export interface BookmarkletMessages {
  /** A fetch failed: not logged in, network. The error's text is added. */
  failed: string;
  /** The site's JSON no longer has the shape the bookmark reads. */
  changed: string;
}

export interface BookmarkletSpec {
  /** A regex literal tested against `location.hostname`, e.g. `/(^|\\.)nordnet\\.no$/`. */
  host: string;
  /** Provider id sent as `src`; Headroom checks it on the way in. */
  src: string;
  /** The bookmark's code version, sent as `bv`. */
  version: number;
  /** Comma-separated payload fields the body defines, e.g. `acc`. */
  fields: string;
  /** The provider's code. */
  body: string;
  /** Where Headroom opens, e.g. `https://headroom.example/assets`. */
  target: string;
  /** The fragment key, e.g. `holdings-import=`. */
  hashKey: string;
  /**
   * The provider's page to log in on. A click anywhere else opens it in a new
   * tab and sends the current tab to Headroom's import window, which waits.
   */
  home: string;
  msg: BookmarkletMessages;
}

/** The name of the Headroom tab that waits for a bookmark's data (see `buildBookmarklet`). */
export const headroomTabName = (src: string): string => `headroom-${src}`;

/** The bookmark's `javascript:` URL. */
export function buildBookmarklet(s: BookmarkletSpec): string {
  const src = `(async()=>{` +
    // Not on the provider's site: open its login in a new tab and Headroom's
    // waiting import window here (an empty payload). Popup blocked: only the
    // provider, in this tab.
    `if(!${s.host}.test(location.hostname)){if(window.open(${JSON.stringify(s.home)},'_blank'))location.href=${JSON.stringify(s.target)}+'#${s.hashKey}';else location.href=${JSON.stringify(s.home)};return}` +
    // Shape checks: when the site changes its JSON, `ok` throws Z and the user
    // sees `changed` instead of Headroom getting empty or wrong figures.
    `const Z={},ok=c=>{if(!c)throw Z};` +
    `try{` +
    s.body +
    `const d=btoa(unescape(encodeURIComponent(JSON.stringify({v:1,bv:${s.version},src:'${s.src}',${s.fields}}))));` +
    // The named tab is the waiting import window when the browser lets this
    // site reach it (it opened this tab); else a new tab. Safari (and Chrome
    // after a slow fetch) blocks a popup that is not tied to the click; then
    // open Headroom in this tab instead.
    `const u=${JSON.stringify(s.target)}+'#${s.hashKey}'+d;if(!window.open(u,'${headroomTabName(s.src)}'))location.href=u` +
    `}catch(e){alert(e===Z?${JSON.stringify(s.msg.changed)}:${JSON.stringify(s.msg.failed)}+' ('+e.message+')')}})()`;
  return `javascript:${encodeURIComponent(src)}`;
}
