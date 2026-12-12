// Lønn: jobs, salary entries, bonuses, overtime and the hours actually worked;
// payslips, the tax card and the payday. Thin wrappers over mcp/mutations.ts.

import { z } from 'zod';
import type { SalaryChangeType, BonusType } from '../../src/context/FinanceContext';
import type { PayPeriod } from '../../src/lib/forskuddstrekk';
import { makeId } from '../../src/lib/savingsMigration';
import {
  SALARY_CHANGE_TYPES, BONUS_TYPES, PAY_PERIODS,
  addJob, updateJob, deleteJob, addSalary, updateSalary, deleteSalary, addBonus, updateBonus, deleteBonus,
  addOvertime, updateOvertime, deleteOvertime, addHoursSnapshot, updateHoursSnapshot, deleteHoursSnapshot,
  setPayslip, deletePayslip, setTaxCard, setPayday,
} from '../mutations';
import { runReport } from '../tools/write';
import { action, deleteKind, fieldsOf, recordId, recordKind, recordMonth, type Area } from './types';

const kr = z.number().min(0);
const pct = z.number().min(0).max(100);
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const salaryChangeEnum = z.enum(SALARY_CHANGE_TYPES as unknown as [SalaryChangeType, ...SalaryChangeType[]]);
const bonusTypeEnum = z.enum(BONUS_TYPES as unknown as [BonusType, ...BonusType[]]);
const payPeriodEnum = z.enum(PAY_PERIODS as unknown as [PayPeriod, ...PayPeriod[]]);

const jobIdHelp = 'Job id from get_salary_and_tax jobs.';
const rowJobIdHelp = `${jobIdHelp} On update null makes the row unassigned (it then shows under "Unassigned" on the Salary page).`;
const notesHelp = 'Free text; on update "" removes the notes.';
const inBudgetHelp = "Count this toward that month's budget income.";

const jobFields = {
  role: z.string().max(200).optional().describe('Job title. Default "" on create.'),
  startDate: month12.optional().describe("First month worked 'YYYY-MM'. Required on create."),
  contractedHoursPerWeek: z.number().min(0).max(168).optional().describe('Contracted hours per week. Default 37.5 on create.'),
};

const overtimeHours = z.number().min(0).max(10_000).describe('Overtime hours worked. Required on create.');
const overtimeAmount = kr.describe('Gross amount paid in kr. Required on create.');

export const incomeArea: Area = {
  name: 'Lønn',
  tools: [
    {
      kind: 'write',
      name: 'edit_income',
      title: 'Change jobs, salary, bonuses, overtime and hours',
      about: 'Change income (Lønn): add or change a job (or end it), a salary entry, a bonus, an overtime payout or the hours actually worked.',
      purpose: 'jobs, salary entries, bonuses, overtime, the hours actually worked.',
      kinds: [
        recordKind({
          name: 'job',
          line: 'a job (employment), as the Salary page\'s job dialog (ids in get_salary_and_tax jobs). On create: employer and startDate. '
            + 'To record that you left a job, update its endDate; ending a job does not touch its salary, bonus, overtime or hours rows.',
          create: {
            employer: z.string().trim().min(1).max(200).describe('Required on create.'),
            ...jobFields,
            startDate: month12.describe("First month worked 'YYYY-MM'. Required on create."),
            endDate: month12.optional().describe("Last month worked 'YYYY-MM'. Leave out for a current job; on update null makes it a current job again."),
            onCallAnnual: kr.optional().describe('Extra gross kr per year from on-call (vakt). Leave out for none; on update null = none.'),
            initialSalary: z.number().positive().optional()
              .describe('Create only. Gross annual salary in kr at the start; records a salary entry of type "initial" from startDate.'),
            endPreviousJobs: z.boolean().optional()
              .describe('Create only, default true: a new current job (no endDate) ends every earlier current job the month before it starts. false for concurrent jobs.'),
          },
          update: {
            id: z.string().min(1).describe(`For update only: the job's id. ${jobIdHelp}`),
            employer: z.string().trim().min(1).max(200).optional().describe('Required on create.'),
            ...jobFields,
            endDate: month12.nullable().optional().describe("Last month worked 'YYYY-MM'. Leave out for a current job; on update null makes it a current job again."),
            onCallAnnual: kr.nullable().optional().describe('Extra gross kr per year from on-call (vakt). Leave out for none; on update null = none.'),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => {
            if (!input.create) return updateJob(blob, fieldsOf(input));
            const { initialSalary, ...rest } = fieldsOf(input);
            return addJob(blob, { ...rest, ...(initialSalary !== undefined ? { initialSalary: { id: crypto.randomUUID(), grossAnnual: initialSalary } } : {}) });
          },
          example: { create: { employer: 'Northwind AS', role: 'Analyst', startDate: '2027-02', initialSalary: 690000 }, update: { id: 'j1', contractedHoursPerWeek: 40 } },
        }),
        recordKind({
          name: 'salary',
          line: 'a salary level of a job from a month on (ids in get_salary_and_tax salaryHistory). On create: jobId (must exist), effectiveDate, grossAnnual and changeType.',
          create: {
            jobId: z.string().min(1).describe(`${jobIdHelp} Required on create.`),
            effectiveDate: month12.describe("'YYYY-MM' the salary applies from. Required on create."),
            grossAnnual: kr.describe('Gross annual salary in kr. Required on create.'),
            changeType: salaryChangeEnum.describe('Required on create.'),
            notes: z.string().optional().describe(notesHelp),
          },
          update: {
            id: z.string().min(1).describe('For update only: the entry\'s id (from get_salary_and_tax salaryHistory).'),
            jobId: z.string().min(1).optional().describe(`${jobIdHelp} Required on create.`),
            effectiveDate: month12.optional().describe("'YYYY-MM' the salary applies from. Required on create."),
            grossAnnual: kr.optional().describe('Gross annual salary in kr. Required on create.'),
            changeType: salaryChangeEnum.optional().describe('Required on create.'),
            notes: z.string().max(1000).optional().describe(notesHelp),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create ? addSalary(blob, fieldsOf(input)) : updateSalary(blob, fieldsOf(input))),
          example: { create: { jobId: 'j1', effectiveDate: '2027-07', grossAnnual: 745000, changeType: 'promotion' }, update: { id: 'sal1', notes: 'Starting salary' } },
        }),
        recordKind({
          name: 'bonus',
          line: 'a bonus payment (ids in get_salary_and_tax bonusesThisYear, older years in get_raw_data bonuses). On create: date, amount and type. '
            + 'OTP already posted for it is not taken back when it is edited down; edited up, only the extra pay posts, within the 12G room left for the year.',
          create: {
            date: isoDate.describe("Payout date 'YYYY-MM-DD'. Required on create."),
            amount: kr.describe('Gross amount in kr. Required on create.'),
            type: bonusTypeEnum.describe('Required on create.'),
            jobId: z.string().min(1).optional().describe(`${rowJobIdHelp} Must exist when given.`),
            includeInBudget: z.boolean().optional().describe(inBudgetHelp),
            notes: z.string().optional().describe(notesHelp),
          },
          update: {
            id: z.string().min(1).describe('For update only: the bonus\'s id (from get_salary_and_tax bonusesThisYear, or get_raw_data bonuses).'),
            date: isoDate.optional().describe("Payout date 'YYYY-MM-DD'. Required on create."),
            amount: kr.optional().describe('Gross amount in kr. Required on create.'),
            type: bonusTypeEnum.optional().describe('Required on create.'),
            jobId: z.string().min(1).nullable().optional().describe(`${rowJobIdHelp} Must exist when given.`),
            includeInBudget: z.boolean().optional().describe(inBudgetHelp),
            notes: z.string().max(1000).optional().describe(notesHelp),
          },
          // An app-made id holds the time the row was made, which the OTP record reads (pensionAccrual otpRecordOf).
          newId: () => makeId('bon'),
          build: (blob, input) => (input.create ? addBonus(blob, fieldsOf(input)) : updateBonus(blob, fieldsOf(input))),
          example: { create: { date: '2027-03-31', amount: 15000, type: 'annual', jobId: 'j1' }, update: { id: 'b1', notes: 'Paid in March' } },
        }),
        recordKind({
          name: 'overtime',
          line: 'an overtime payout, as the Salary page\'s record dialog (ids in get_salary_and_tax overtimeThisYear, older years in get_raw_data overtime). On create: date, hours and amount. OTP as for a bonus.',
          create: {
            date: isoDate.describe("Payout date 'YYYY-MM-DD'. Required on create."),
            hours: overtimeHours,
            amount: overtimeAmount,
            includeInBudget: z.boolean().optional().describe(inBudgetHelp),
            notes: z.string().max(1000).optional().describe(notesHelp),
            jobId: z.string().min(1).optional().describe(`${rowJobIdHelp} Leave out for unassigned.`),
          },
          update: {
            id: z.string().min(1).describe('For update only: the row\'s id (from get_salary_and_tax overtimeThisYear, or get_raw_data overtime).'),
            date: isoDate.optional().describe("Payout date 'YYYY-MM-DD'. Required on create."),
            hours: overtimeHours.optional(),
            amount: overtimeAmount.optional(),
            jobId: z.string().min(1).nullable().optional().describe(`${rowJobIdHelp} Leave out for unassigned.`),
            includeInBudget: z.boolean().optional().describe(inBudgetHelp),
            notes: z.string().max(1000).optional().describe(notesHelp),
          },
          // An app-made id holds the time the row was made, which the OTP record reads (pensionAccrual otpRecordOf).
          newId: () => makeId('ot'),
          build: (blob, input) => (input.create ? addOvertime(blob, fieldsOf(input)) : updateOvertime(blob, fieldsOf(input))),
          example: { create: { date: '2027-01-20', hours: 6, amount: 3100, jobId: 'j1' }, update: { id: 'ot1', includeInBudget: true } },
        }),
        recordKind({
          name: 'hours_snapshot',
          line: 'the hours per week actually worked from a month on (the Salary page\'s "hours change"), for the real hourly pay (ids in get_salary_and_tax hoursSnapshots). On create: periodMonth and actualHoursPerWeek.',
          create: {
            periodMonth: month12.describe("'YYYY-MM' the hours apply from. Required on create."),
            actualHoursPerWeek: z.number().min(0).max(168).describe('Hours actually worked per week. Required on create.'),
            jobId: z.string().min(1).optional().describe(`${rowJobIdHelp} Give the job active in the row's month.`),
            notes: z.string().max(1000).optional().describe(notesHelp),
          },
          update: {
            id: z.string().min(1).describe('For update only: the row\'s id (from get_salary_and_tax hoursSnapshots).'),
            periodMonth: month12.optional().describe("'YYYY-MM' the hours apply from. Required on create."),
            actualHoursPerWeek: z.number().min(0).max(168).optional().describe('Hours actually worked per week. Required on create.'),
            jobId: z.string().min(1).nullable().optional().describe(`${rowJobIdHelp} Give the job active in the row's month.`),
            notes: z.string().max(1000).optional().describe(notesHelp),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create ? addHoursSnapshot(blob, fieldsOf(input)) : updateHoursSnapshot(blob, fieldsOf(input))),
          example: { create: { periodMonth: '2027-02', actualHoursPerWeek: 39, jobId: 'j1' }, update: { id: 'hs1', actualHoursPerWeek: 41 } },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_payslips',
      title: 'Change payslips, the tax card and the payday',
      about: 'Change payslips and pay settings (Lønn): store one month\'s payslip (its net pay becomes that month\'s income), set the tax card (skattekort), or set the payday.',
      purpose: 'payslips, the tax card (skattekort), the payday.',
      actions: [
        action({
          name: 'set_payslip',
          object: 'payslip',
          line: 'store one month\'s payslip figures, as the payslip import does, replacing one already stored for the month; the net pay also becomes that month\'s income override (the real take-home). Figures are for the pay period, in kr. Stored payslips: list_payslips.',
          shape: {
            month: month12.describe("The pay month 'YYYY-MM'."),
            net: kr.describe('Net pay (Netto til utbetaling). Also becomes the month\'s income override.'),
            gross: kr.optional().describe('Gross pay for the period (Bruttolønn). Default 0.'),
            tax: kr.optional().describe('Tax withheld for the period (Forskuddstrekk), as a positive number. Default 0.'),
            base: kr.optional().describe('Base monthly salary (Månedslønn). Default 0.'),
            holidayPay: kr.optional().describe('Holiday pay (feriepenger) accrued so far this year, as the payslip shows it. Leave out if not on the payslip.'),
            reimbursements: z.array(z.strictObject({
              ref: z.string().min(1).max(100).describe('The line\'s reference, e.g. the claim number «318-2026».'),
              amount: z.number().positive().describe('Kr paid back on the line.'),
            })).max(100).nullable().optional().describe(
              'Expense refund lines on the payslip (Tripletex «Ansattutlegg nummer …»), all part of net. Stored on the payslip; the budget then takes exactly their total out of the month\'s income. '
              + 'Each line is matched to open outlays paid on or before the month\'s payday (nominal day, no weekend shift; month end without a payday): one of the same amount, else the smallest set that adds up. Those are marked refunded. '
              + 'Leave out to keep the lines already stored for the month (nothing is matched again). [] says the slip has none; null removes the lines so the month falls back to the outlays marked by hand. When lines are replaced or removed, the month\'s earlier payslip matches are opened first. '
              + 'The result has refunds { matched, unmatched } (null when no lines were given) and reopened (ids of earlier matches open again).',
            ),
          },
          call: (input) => runReport((blob) => setPayslip(blob, input)),
          example: { month: '2026-10', net: 49800, gross: 74000, tax: 24200 },
        }),
        action({
          name: 'set_tax_card',
          object: 'tax_card',
          line: 'set the skattekort the Salary page uses for this year\'s withholding and budget income: kind "table" with table, kind "percent" with pct, or kind "none" to remove it. The current card is in get_salary_and_tax taxCard.',
          shape: {
            kind: z.enum(['table', 'percent', 'none']).describe('"table" = a tabelltrekk card, "percent" = a prosenttrekk card, "none" removes the card.'),
            table: z.string().regex(/^\s*\d{4}\s*$/).optional()
              .describe('kind "table" only: the four-digit number on the card (8000-8400 or 9010-9400 in steps of 10, or a special table such as 7300, 7350, 7500, 7700, 6300 or 0100).'),
            period: payPeriodEnum.optional().describe('kind "table" only: the pay period of the table, "month" (monthly pay), "14d" or "week". Default the stored period, else "month".'),
            pct: pct.optional().describe('kind "percent" only: withholding percent 0-100.'),
            year: z.number().int().min(2000).max(2100).optional().describe('The income year the card is for. Default this year; the app only applies a card in its own year. Not with kind "none".'),
          },
          build: (blob, input) => setTaxCard(blob, input),
          example: { kind: 'percent', pct: 33 },
        }),
        action({
          name: 'set_payday',
          object: 'payday',
          line: 'set the day of the month salary is paid; it decides when the app asks for the month\'s income. The current value is in get_salary_and_tax payday.',
          shape: { day: z.number().int().min(0).max(31).describe('1-31, or 0 to unset it.') },
          build: (blob, input) => setPayday(blob, input),
          example: { day: 15 },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'job',
      line: 'a job with its salary, bonus, overtime and hours rows (OTP already posted for them stays); an OTP scheme linked to it falls back to every job\'s pay. To record that you left a job, use edit_income update with its endDate instead.',
      keys: { id: recordId },
      build: (blob, keys) => deleteJob(blob, keys),
      example: { id: 'j1' },
    }),
    deleteKind({
      name: 'salary',
      line: 'a salary entry.',
      keys: { id: recordId },
      build: (blob, keys) => deleteSalary(blob, keys),
      example: { id: 'sal1' },
    }),
    deleteKind({
      name: 'bonus',
      line: 'a bonus; OTP already posted for it stays, and the same row typed in again takes over what was posted for it.',
      keys: { id: recordId },
      build: (blob, keys) => deleteBonus(blob, keys),
      example: { id: 'b1' },
    }),
    deleteKind({
      name: 'overtime',
      line: 'an overtime row; OTP as for a bonus.',
      keys: { id: recordId },
      build: (blob, keys) => deleteOvertime(blob, keys),
      example: { id: 'ot1' },
    }),
    deleteKind({
      name: 'hours_snapshot',
      line: 'an hours row.',
      keys: { id: recordId },
      build: (blob, keys) => deleteHoursSnapshot(blob, keys),
      example: { id: 'hs1' },
    }),
    deleteKind({
      name: 'payslip',
      line: 'one month\'s stored payslip; the month\'s income override stays (edit_budget action set_month_income with clear: true removes it).',
      keys: { month: recordMonth },
      build: (blob, keys) => deletePayslip(blob, keys),
      example: { month: '2026-06' },
    }),
  ],
};
