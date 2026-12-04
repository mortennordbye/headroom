import { describe, expect, it } from 'vitest';
import { nb, enUS } from 'date-fns/locale';
import { dateFnsLocale, intlLocale } from './locale';

describe('intlLocale', () => {
  it('maps each language to its Intl tag', () => {
    expect(intlLocale('nb')).toBe('nb-NO');
    expect(intlLocale('en')).toBe('en-US');
  });
});

describe('dateFnsLocale', () => {
  it('maps each language to its date-fns locale', () => {
    expect(dateFnsLocale('nb')).toBe(nb);
    expect(dateFnsLocale('en')).toBe(enUS);
  });
});
