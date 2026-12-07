// The «Headroom: hent skattedata» bookmark. It runs collect.js on
// skatt.skatteetaten.no with the user's own login and opens Headroom's Salary
// page at /salary#skatteetaten-import=<base64>, with the data in the URL
// fragment (see ../bookmarklet/frame.ts). Headroom's server never talks to
// Skatteetaten and never sees the session.
//
// collect.js is loaded as raw text so no build step (minifier, esbuild name
// helpers) changes it. The endpoints are Skatteetaten's internal ones, not a
// public API, so they can change: collect.js checks the shape it reads, and
// Headroom checks the data again (parseSkatteetatenLink). The console code
// (`bookmarkletSource`, the «Fil» tab) is the fallback; it downloads a file.
import { buildBookmarklet, type BookmarkletMessages } from '../bookmarklet/frame';
import source from './collect.js?raw';

/** collect.js without its header comment, for the bookmark (shorter URL). */
const code = source.replace(/^\/\*[\s\S]*?\*\/\n/, '');

export const SKATTEETATEN_IMPORT_HASH = 'skatteetaten-import=';

/**
 * Raise this whenever the bookmark's code changes (collect.js included), so an
 * import from an older bookmark asks the user to make a new one. A test holds
 * a fingerprint of the code per version and fails when the code changes
 * without a new version.
 */
export const SKATTEETATEN_BOOKMARK_VERSION = 1;

/** The bookmark's `javascript:` URL. `target` is where Headroom opens, e.g. `https://headroom.example/salary`. */
export function buildSkatteetatenBookmarklet(target: string, msg: BookmarkletMessages): string {
  return buildBookmarklet({
    host: '/^skatt\\.skatteetaten\\.no$/',
    src: 'skatteetaten',
    version: SKATTEETATEN_BOOKMARK_VERSION,
    fields: 'exp',
    target,
    hashKey: SKATTEETATEN_IMPORT_HASH,
    // The data is only readable from this origin (www.skatteetaten.no gets a
    // CORS block), so from anywhere else go to Min side for a second click.
    home: 'https://skatt.skatteetaten.no/web/minside/',
    msg,
    // Not signed in, or nothing readable: no a-melding at all is a failure, not a change.
    body: `\n${code}\n` +
      `const exp=await collectSkatteetatenExport(skatteetatenGet,new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Oslo'}),ok);` +
      `if(!exp.months.length)throw new Error('no a-melding');`,
  });
}

/** The console code for the «Fil» tab: it downloads the file. */
export function bookmarkletSource(): string {
  return `(function(){\n${source}\nrunSkatteetatenBookmarklet(collectSkatteetatenExport);\n})();`;
}

/** collect.js's source, for the tests. */
export const collectorSource: string = source;
