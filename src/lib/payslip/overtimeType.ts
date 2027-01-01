import { isBonusLine } from './bonusType';
import type { PayslipOvertime } from './types';

/**
 * Lines that name overtime or on-call but are not pay for it: holiday pay,
 * deductions, time off, meals, fixed pay («Fast vakttillegg», not «Overtid fastlønnede»).
 */
const NOT_PAY = /feriepeng|holiday pay|trekk|deduct|avspaser|time off|overtidsm[aå]|måltid|meal|diett|\bfast(?!\s*ansat|l[øo]nn(?:ede|et)|l[øo]nte)|\bfixed/i;
/** «Nattevakt» and «Ekstravakt» are worked shifts, so they are not read. */
const ON_CALL = /\bon[- ]?call|stand-?by|beredskap|(?:\b|hjemme|bak|helge)vakt(?!mester)/i;
/** Words for work done during an on-call period, in an on-call line. */
const CALL_OUT = /utrykning|tilkall|call-?outs?\b|\bservice\b|\baktiv|\bactive/i;

/** What a pay line pays for, or null when it is neither overtime nor on-call. */
export function overtimeKind(text: string): PayslipOvertime['kind'] | null {
  if (isBonusLine(text) || NOT_PAY.test(text)) return null;
  if (/overtid|overtime/i.test(text)) return 'overtime';
  if (/utrykning|call-?outs?\b/i.test(text)) return 'callOut';
  if (!ON_CALL.test(text)) return null;
  return CALL_OUT.test(text) ? 'callOut' : 'onCall';
}
