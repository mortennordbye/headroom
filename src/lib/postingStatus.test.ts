import { describe, it, expect } from 'vitest';
import { postingStatus } from './postingStatus';

describe('postingStatus', () => {
  it('is manual without a destination', () => {
    expect(postingStatus({}, '2026-06')).toBe('manual');
    expect(postingStatus({ lastPostedMonth: '2026-06' }, '2026-06')).toBe('manual');
  });

  it('is paused when the automation is paused, whatever the stamp', () => {
    expect(postingStatus({ destinationKind: 'debt', automationPaused: true, lastPostedMonth: '2026-06' }, '2026-06')).toBe('paused');
  });

  it('is posted up to the stamp and due after it', () => {
    const e = { destinationKind: 'mortgage' as const, lastPostedMonth: '2026-05' };
    expect(postingStatus(e, '2026-04')).toBe('posted');
    expect(postingStatus(e, '2026-05')).toBe('posted');
    expect(postingStatus(e, '2026-06')).toBe('due');
    expect(postingStatus({ destinationKind: 'mortgage' }, '2026-06')).toBe('due');
  });

  it('is uncovered for a stamped month whose interest was not covered (0 included)', () => {
    const e = { destinationKind: 'debt' as const, lastPostedMonth: '2026-05', uncoveredMonths: { '2026-04': 0, '2026-05': 120 } };
    expect(postingStatus(e, '2026-04')).toBe('uncovered');
    expect(postingStatus(e, '2026-05')).toBe('uncovered');
    expect(postingStatus(e, '2026-03')).toBe('posted');
  });
});
