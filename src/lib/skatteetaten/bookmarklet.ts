// The «Headroom: hent skattedata» bookmarklet. Its code is collect.js, loaded
// as raw text so no build step (minifier, esbuild name helpers) changes it.
// Nothing leaves the user's browser but the downloaded file; Headroom's server
// never talks to Skatteetaten and never sees the session.
//
// The endpoints are Skatteetaten's internal ones, not a public API, so they can
// change. collect.js reads them defensively and the import refuses a file that
// does not parse (parseSkatteetatenExport).
import source from './collect.js?raw';

/** The bookmarklet's code as one script, also for pasting into the console. */
export function bookmarkletSource(): string {
  return `(function(){\n${source}\nrunSkatteetatenBookmarklet(collectSkatteetatenExport);\n})();`;
}

/** The `javascript:` URL for the bookmark. Browsers URL-decode it, so the code is encoded. */
export function bookmarkletHref(): string {
  return `javascript:${encodeURIComponent(`void ${bookmarkletSource()}`)}`;
}

/** collect.js's source, for the tests and for running the collector without the download step. */
export const collectorSource: string = source;
