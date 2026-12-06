import { describe, it, expect } from 'vitest';
import { desktopReturnUrl } from './bankReturn';

describe('desktopReturnUrl', () => {
  it('passes the code and state on to the headroom:// scheme', () => {
    expect(desktopReturnUrl('?code=abc&state=s-1')).toBe('headroom://bank-callback?code=abc&state=s-1');
  });

  it('passes a bank error on', () => {
    expect(desktopReturnUrl('?error=access_denied&state=s-1')).toBe('headroom://bank-callback?state=s-1&error=access_denied');
  });

  it('drops every other parameter', () => {
    expect(desktopReturnUrl('?code=abc&state=s-1&next=https://evil.example')).toBe('headroom://bank-callback?code=abc&state=s-1');
  });

  it('keeps encoded values encoded', () => {
    expect(desktopReturnUrl('?code=a%2Bb%26c&state=s')).toBe('headroom://bank-callback?code=a%2Bb%26c&state=s');
  });

  it('returns null when the address holds no answer', () => {
    expect(desktopReturnUrl('')).toBeNull();
    expect(desktopReturnUrl('?state=s-1')).toBeNull();
  });
});
