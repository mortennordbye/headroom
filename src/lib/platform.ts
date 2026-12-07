/** The Electron desktop app. It has no service worker, so no PWA update prompt and no push. */
export const IS_DESKTOP = typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron');

/** iPhone or iPad, including iPadOS that reports itself as a Mac. */
export const IS_IOS = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1));

/** Running as an installed app (Home Screen / standalone window), not in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
