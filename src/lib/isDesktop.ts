// True inside the Electron desktop app (desktop/main.js), whose user agent names Electron.
export const IS_DESKTOP = navigator.userAgent.includes('Electron');
