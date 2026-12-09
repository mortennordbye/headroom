// The headroom:// handler takes input from any web page, so these cases pin what
// may pass through to the local server and what must be dropped.

import { describe, it, expect } from 'vitest';
import { callbackPath, findDeepLink } from './deepLink.js';

describe('callbackPath', () => {
  it('forwards the code and state to the local callback route', () => {
    expect(callbackPath('headroom://bank-callback?code=abc&state=s-1')).toBe('/api/bank/callback?code=abc&state=s-1');
  });

  it('accepts a trailing slash, which some OSes add', () => {
    expect(callbackPath('headroom://bank-callback/?code=abc&state=s-1')).toBe('/api/bank/callback?code=abc&state=s-1');
  });

  it('forwards a bank error', () => {
    expect(callbackPath('headroom://bank-callback?error=access_denied&state=s-1')).toBe('/api/bank/callback?state=s-1&error=access_denied');
  });

  it('drops every other parameter', () => {
    expect(callbackPath('headroom://bank-callback?code=a&state=s&redirect=https://evil.example')).toBe('/api/bank/callback?code=a&state=s');
  });

  it('keeps encoded values encoded', () => {
    expect(callbackPath('headroom://bank-callback?code=a%2Bb%26c&state=s')).toBe('/api/bank/callback?code=a%2Bb%26c&state=s');
  });

  it('refuses an answer without a state', () => {
    expect(callbackPath('headroom://bank-callback?code=abc')).toBeNull();
  });

  it('refuses a state without a code or an error', () => {
    expect(callbackPath('headroom://bank-callback?state=s')).toBeNull();
  });

  it('refuses another scheme, host or path', () => {
    expect(callbackPath('https://bank-callback?code=a&state=s')).toBeNull();
    expect(callbackPath('headroom://settings?code=a&state=s')).toBeNull();
    expect(callbackPath('headroom://bank-callback/../api/data?code=a&state=s')).toBeNull();
  });

  it('refuses an oversized value', () => {
    expect(callbackPath(`headroom://bank-callback?code=${'a'.repeat(5000)}&state=s`)).toBeNull();
  });

  it('refuses text that is not an address', () => {
    expect(callbackPath('not a url')).toBeNull();
    expect(callbackPath(undefined)).toBeNull();
  });
});

describe('findDeepLink', () => {
  it('finds the address among the arguments Windows passes', () => {
    expect(findDeepLink(['C:\\Headroom\\Headroom.exe', '--allow-file-access', 'headroom://bank-callback?code=a&state=s']))
      .toBe('headroom://bank-callback?code=a&state=s');
  });

  it('returns null when there is none', () => {
    expect(findDeepLink(['/Applications/Headroom.app/Contents/MacOS/Headroom'])).toBeNull();
    expect(findDeepLink(undefined)).toBeNull();
  });
});
