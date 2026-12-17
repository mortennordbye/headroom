import { describe, it, expect } from 'vitest';
import { Script, runInNewContext } from 'node:vm';
import { buildBookmarklet } from './frame';
import { decodeLinkPayload, isOutdatedBookmark, readLinkEnvelope } from './link';

const encode = (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));
const spec = {
  host: '/(^|\\.)example\\.no$/', src: 'demo', version: 3, fields: 'acc', body: 'const acc=[1];ok(acc.length);',
  target: 'https://h.example/salary', hashKey: 'demo-import=', home: 'https://www.example.no/login', msg: { failed: 'b', changed: 'c' },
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

  // Run the bookmark on a page: where the tabs go, and what it alerts.
  const run = async (hostname: string, popups: boolean) => {
    const opened: [string, string][] = [];
    const alerts: string[] = [];
    const location = { hostname, href: '' };
    const tab: { opener?: unknown } = { opener: 'this tab' };
    const window = { open: (u: string, name: string) => { opened.push([u, name]); return popups ? tab : null; } };
    const code = decodeURIComponent(buildBookmarklet(spec).slice('javascript:'.length));
    await runInNewContext(code, { location, window, alert: (m: string) => alerts.push(m), btoa });
    return { opened, alerts, href: location.href, opener: tab.opener };
  };

  it('on another site opens the provider in a new tab and Headroom\'s waiting window here, with no alert', async () => {
    expect(await run('news.example.com', true)).toEqual({
      opened: [['https://www.example.no/login', '_blank']],
      alerts: [],
      href: 'https://h.example/salary#demo-import=',
      opener: null,
    });
  });
  it('on another site with popups blocked goes to the provider in this tab', async () => {
    expect(await run('news.example.com', false)).toMatchObject({ alerts: [], href: 'https://www.example.no/login' });
  });
  it('on the provider opens Headroom with the data in a new tab, or this tab when blocked', async () => {
    const sent = await run('www.example.no', true);
    expect(sent.opened).toHaveLength(1);
    expect(sent.opened[0][0]).toMatch(/^https:\/\/h\.example\/salary#demo-import=./);
    expect(sent.opened[0][1]).toBe('_blank');
    expect(sent.href).toBe('');
    const blocked = await run('www.example.no', false);
    expect(blocked.href).toBe(blocked.opened[0][0]);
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
