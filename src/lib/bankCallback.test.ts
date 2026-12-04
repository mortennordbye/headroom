import { describe, it, expect } from 'vitest';
import { callbackQuery } from './bankCallback';
import { isFreshPending } from '../../server/bank.js';

describe('callbackQuery', () => {
  it('reads code and state from the full https address of the error page', () => {
    expect(callbackQuery('https://localhost:8080/api/bank/callback?code=abc-123&state=9f1e'))
      .toBe('code=abc-123&state=9f1e');
  });

  it('keeps only code, state and error, and drops a hash', () => {
    expect(callbackQuery('https://h/api/bank/callback?state=s&foo=bar&code=c#frag')).toBe('code=c&state=s');
  });

  it('passes on an error from the bank so the server can report it', () => {
    expect(callbackQuery('https://h/api/bank/callback?error=access_denied&state=s')).toBe('state=s&error=access_denied');
  });

  it('accepts the query part alone and trims spaces', () => {
    expect(callbackQuery('  code=c&state=s \n')).toBe('code=c&state=s');
  });

  it('keeps encoded characters intact', () => {
    expect(callbackQuery('https://h/cb?code=a%2Bb%3D&state=s')).toBe('code=a%2Bb%3D&state=s');
  });

  it('returns null for text with no code and no error', () => {
    expect(callbackQuery('')).toBeNull();
    expect(callbackQuery('https://localhost:8080/api/bank/callback')).toBeNull();
    expect(callbackQuery('https://localhost:8080/api/bank/callback?state=s')).toBeNull();
    expect(callbackQuery('hello')).toBeNull();
  });
});

describe('isFreshPending', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  it('is open for a link started less than an hour ago', () => {
    expect(isFreshPending(now - 5 * 60 * 1000, now)).toBe(true);
  });
  it('is closed after an hour, for a future time, and for no time', () => {
    expect(isFreshPending(now - 60 * 60 * 1000, now)).toBe(false);
    expect(isFreshPending(now + 1000, now)).toBe(false);
    expect(isFreshPending(Number.NaN, now)).toBe(false);
  });
});
