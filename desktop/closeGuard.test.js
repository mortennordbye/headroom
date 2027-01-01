// The desktop app kills its server child on quit. A save the page sends on its
// way out must land first, and choosing Stay must leave the app as it was.

import { describe, it, expect, vi } from 'vitest';
import { settlePage, pageWouldAskToStay, createCloseGuard } from './closeGuard.js';

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const save = deferred();
  const calls = [];
  const guard = createCloseGuard({
    settle: vi.fn(() => save.promise),
    closeWindow: () => calls.push('close'),
    quitApp: () => calls.push('quit'),
  });
  const close = () => { const e = { preventDefault: vi.fn() }; guard.onClose(e); return e; };
  return { guard, save, calls, close };
}

describe('createCloseGuard', () => {
  it('holds a quit until the page has saved, then quits', async () => {
    const { guard, save, calls, close } = setup();
    guard.beforeQuit();
    expect(close().preventDefault).toHaveBeenCalled();
    await flush();
    expect(calls).toEqual([]);
    save.resolve();
    await flush();
    expect(calls).toEqual(['quit']);
    // The quit comes back through close: now it goes.
    expect(close().preventDefault).not.toHaveBeenCalled();
  });

  it('closes the window instead when it was only a close', async () => {
    const { save, calls, close } = setup();
    close();
    save.resolve();
    await flush();
    expect(calls).toEqual(['close']);
  });

  it('Stay calls the quit off, so a later server crash is reported, and saves again on the next close', async () => {
    const { guard, save, calls, close } = setup();
    guard.beforeQuit();
    close();
    save.resolve();
    await flush();
    expect(guard.quitting).toBe(true);
    guard.stay();
    expect(guard.quitting).toBe(false);
    expect(close().preventDefault).toHaveBeenCalled();
    await flush();
    expect(calls).toEqual(['quit', 'close']);
  });
});

describe('settlePage', () => {
  it('waits for the page to save', async () => {
    const save = deferred();
    const webContents = { executeJavaScript: vi.fn(() => save.promise) };
    let done = false;
    void settlePage(webContents, 1_000).then(() => { done = true; });
    await flush();
    expect(done).toBe(false);
    save.resolve(true);
    await flush();
    expect(done).toBe(true);
  });

  it('gives up after the timeout, and on an error', async () => {
    vi.useFakeTimers();
    const hung = { executeJavaScript: vi.fn(() => new Promise(() => {})) };
    let done = false;
    void settlePage(hung, 1_000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toBe(true);
    vi.useRealTimers();
    const broken = { executeJavaScript: vi.fn(() => Promise.reject(new Error('gone'))) };
    await expect(settlePage(broken, 1_000)).resolves.toBeNull();
  });
});

describe('pageWouldAskToStay', () => {
  // Runs the script against a stand-in window, as the page would.
  const page = (onBeforeUnload) => {
    const window = new EventTarget();
    if (onBeforeUnload) window.addEventListener('beforeunload', onBeforeUnload);
    return { executeJavaScript: async (js) => new Function('window', `return ${js}`)(window) };
  };

  it('follows the beforeunload answer of the page', async () => {
    await expect(pageWouldAskToStay(page((e) => e.preventDefault()))).resolves.toBe(true);
    await expect(pageWouldAskToStay(page(() => {}))).resolves.toBe(false);
    await expect(pageWouldAskToStay(page())).resolves.toBe(false);
  });

  it('counts an error or no answer as unsaved', async () => {
    await expect(pageWouldAskToStay({ executeJavaScript: () => Promise.reject(new Error('gone')) })).resolves.toBe(true);
    await expect(pageWouldAskToStay({ executeJavaScript: () => new Promise(() => {}) }, 5)).resolves.toBe(true);
  });
});
