import { describe, it, expect } from 'vitest';
import { Script } from 'node:vm';
import { buildBookmarklet } from './frame';
import { decodeLinkPayload, isOutdatedBookmark, readLinkEnvelope } from './link';

const encode = (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));
const spec = {
  host: '/(^|\\.)example\\.no$/', src: 'demo', version: 3, fields: 'acc', body: 'const acc=[1];ok(acc.length);',
  target: 'https://h.example/salary', hashKey: 'demo-import=', msg: { notSite: 'a', failed: 'b', changed: 'c' },
};

describe('buildBookmarklet', () => {
  it('builds a javascript: URL whose code compiles and sends v, bv, src and the fields', () => {
    const href = buildBookmarklet(spec);
    const prefix = 'javascript:';
    expect(href.slice(0, prefix.length)).toBe(prefix);
    const code = decodeURIComponent(href.slice(prefix.length));
    expect(() => new Script(code)).not.toThrow();
    expect(code).toContain("{v:1,bv:3,src:'demo',acc}");
    expect(code).toContain(`"https://h.example/salary"+'#demo-import='+d`);
  });
});

describe('decodeLinkPayload and readLinkEnvelope', () => {
  it('reads UTF-8 JSON from the fragment and the bookmark version', () => {
    const raw = decodeLinkPayload(encodeURIComponent(encode({ v: 1, bv: 2, src: 'demo', name: 'Bø' })));
    expect(raw).toEqual({ v: 1, bv: 2, src: 'demo', name: 'Bø' });
    expect(readLinkEnvelope(raw, 'demo')).toEqual({ record: raw, bookmarkVersion: 2 });
  });
  it('refuses what it cannot read and treats a missing or odd version as 0', () => {
    expect(decodeLinkPayload('%%%')).toBeNull();
    expect(decodeLinkPayload(btoa('not json'))).toBeNull();
    expect(readLinkEnvelope({ v: 2, src: 'demo' }, 'demo')).toBeNull();
    expect(readLinkEnvelope({ v: 1, src: 'other' }, 'demo')).toBeNull();
    expect(readLinkEnvelope([1], 'demo')).toBeNull();
    expect(readLinkEnvelope({ v: 1, src: 'demo' }, 'demo')?.bookmarkVersion).toBe(0);
    expect(readLinkEnvelope({ v: 1, src: 'demo', bv: 'x' }, 'demo')?.bookmarkVersion).toBe(0);
  });
  it('calls a bookmark outdated when its version is below the current one', () => {
    expect(isOutdatedBookmark(undefined, 1)).toBe(true);
    expect(isOutdatedBookmark(1, 2)).toBe(true);
    expect(isOutdatedBookmark(2, 2)).toBe(false);
  });
});
