import { describe, it, expect } from 'vitest';
import { postingStatus } from './postingStatus';

const NOW = '2026-06';
const status = (...args: Parameters<typeof postingStatus>) => postingStatus(...args).status;

describe('postingStatus', () => {
  it('is manual without a destination', () => {
    expect(postingStatus({}, NOW, NOW)).toEqual({ status: 'manual', startsMonth: null });
    expect(status({ lastPostedMonth: '2026-06' }, NOW, NOW)).toBe('manual');
  });

  it('is paused when the automation is paused, whatever the stamp', () => {
    expect(status({ destinationKind: 'debt', automationPaused: true, lastPostedMonth: '2026-06' }, NOW, NOW)).toBe('paused');
    expect(status({ destinationKind: 'debt', automationPaused: true }, NOW, NOW)).toBe('paused');
  });

  it('is posted up to the stamp and due after it', () => {
    const e = { destinationKind: 'mortgage' as const, lastPostedMonth: '2026-05' };
    expect(status(e, '2026-04', NOW)).toBe('posted');
    expect(status(e, '2026-05', NOW)).toBe('posted');
    expect(postingStatus(e, '2026-06', NOW)).toEqual({ status: 'due', startsMonth: null });
  });

  it('a destination never stamped has not started: the runner starts it next month', () => {
    const e = { destinationKind: 'mortgage' as const };
    expect(postingStatus(e, '2026-06', NOW)).toEqual({ status: 'notStarted', startsMonth: '2026-07' });
    expect(postingStatus(e, '2026-03', NOW)).toEqual({ status: 'notStarted', startsMonth: '2026-07' });
    expect(postingStatus(e, '2026-12', '2026-12').startsMonth).toBe('2027-01');
  });

  it('is uncovered for a stamped month whose interest was not covered (0 included)', () => {
    const e = { destinationKind: 'debt' as const, lastPostedMonth: '2026-05', uncoveredMonths: { '2026-04': 0, '2026-05': 120 } };
    expect(status(e, '2026-04', NOW)).toBe('uncovered');
    expect(status(e, '2026-05', NOW)).toBe('uncovered');
    expect(status(e, '2026-03', NOW)).toBe('posted');
  });
});
