// Shared text helpers for transaction matching.

/**
 * Normalize a string for substring matching: lowercase, turn the separators
 * payment rails glue onto merchant names into spaces, and collapse whitespace.
 *
 * Card feeds prefix the real merchant with the rail that carried the payment —
 * `Vipps*Kitch n`, `VFI*Fotballfesten`, `SVEA*Bikeshop.no`, `Zettle_*60 degrees`,
 * `PP*Flixtools`, `GOOGLE*CLOUD`. Left as-is, `google*cloud` misses the
 * `google cloud` keyword and every rail-prefixed merchant reads as one long
 * token. Splitting on `*`/`_` exposes the merchant to the same keyword table as
 * a plain card purchase.
 *
 * Both sides of a comparison must go through this — see `buildMatchHaystack`
 * for the haystack, and call it directly on the needle (user rule, search
 * query) so a rule the user typed with a `*` in it still matches.
 */
export function normalizeMatchText(raw: string | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[*_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build the lowercased search "haystack" used by every keyword / rule / label
 * matcher over a transaction's merchant + description.
 *
 * The single leading and trailing spaces are word-boundary padding: a keyword
 * written with a boundary space (e.g. ' esso', 'vy ') then only matches at a real
 * word edge — ' esso' won't hit inside 'espresso'. Every matcher must build its
 * haystack here so that boundary trick stays uniform across the codebase.
 */
export function buildMatchHaystack(merchant?: string, description?: string): string {
  return ` ${normalizeMatchText(`${merchant ?? ''} ${description ?? ''}`)} `;
}

/** Lowercased text without accents, ø as o and æ as ae: banks write both "elkjøp" and "elkjop". */
export function foldNordic(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ø/g, 'o').replace(/æ/g, 'ae');
}

/**
 * One pattern for a list of keywords, tested on `foldNordic` text. A keyword is a
 * whole word ('rema' is not in "krematoriet"); `*` at an end leaves that end open
 * ('*apotek*' is in "vitusapotek"). A digit may follow a word that ends in a
 * letter ("rema1000", "vy123"), and come before one of four letters or more
 * ("14.02kiwi"; a shorter word is often a part of a reference code).
 */
export function keywordPattern(keywords: string[]): RegExp {
  return new RegExp(keywords.map((kw) => {
    const word = kw.replace(/^\*|\*$/g, '').replace(/[.+*?^${}()|[\]\\]/g, '\\$&');
    const start = kw.startsWith('*') ? '' : word.length > 3 ? '(?:^|[^a-z])' : '(?:^|[^a-z0-9])';
    const end = kw.endsWith('*') ? '' : /\d$/.test(word) ? '(?![a-z0-9])' : '(?![a-z])';
    return start + word + end;
  }).join('|'));
}
