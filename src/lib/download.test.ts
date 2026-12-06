// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { downloadBlob } from './download';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('downloadBlob', () => {
  it('clicks an attached link and revokes the URL only after the click', () => {
    vi.useFakeTimers();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clicked: { href: string; download: string; attached: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download, attached: document.body.contains(this) });
    });

    downloadBlob(new Blob(['a,b']), 'out.csv');

    expect(clicked).toEqual([{ href: 'blob:x', download: 'out.csv', attached: true }]);
    expect(document.querySelector('a')).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:x');
  });
});
