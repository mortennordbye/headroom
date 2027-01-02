// Selskaper: the companies the user owns (Formue → Selskaper), the other
// owners, who owns what, and the plans. Thin wrappers over mcp/companies.ts.

import { z } from 'zod';
import { getData } from '../client';
import { jsonResult } from '../util';
import {
  COMPANY_FORMS, COMPANY_ROLES, ownedCompaniesView, upsertOwnedCompany, deleteOwnedCompany,
  upsertCompanyOwner, deleteCompanyOwner, setCompanyOwnership, removeCompanyOwnership, companyDividendsView,
  companyPlansView, upsertCompanyPlan, deleteCompanyPlan,
} from '../companies';
import type { CompanyForm, CompanyRole } from '../../src/lib/company/companies';
import { action, deleteKind, recordId, recordKind, view, type Area } from './types';

const formEnum = z.enum(COMPANY_FORMS as [CompanyForm, ...CompanyForm[]]);
const roleEnum = z.enum(COMPANY_ROLES as [CompanyRole, ...CompanyRole[]]);
const krOrNull = z.number().nullable().optional();
const pct = z.number().gt(0).max(100);
const year = z.number().int().min(2000).max(2100).optional().describe('The year; default this year.');
const planId = z.string().min(1).optional()
  .describe('A plan (id from get_companies view plans) instead of today\'s structure. A plan changes nothing in net worth. get_companies view plans refuses it.');
const id = (from: string) => z.string().min(1).describe(`For update only: the record's id (from ${from}).`);
const name = z.string().min(1).max(80);

const companyFields = {
  name: name.optional().describe('Required on create.'),
  orgnr: z.string().nullable().optional().describe('Organisation number, 9 digits with a valid check digit.'),
  form: formEnum.optional().describe('AS by default on create. An ENK is always owned by the user alone at 100 % and owns nothing.'),
  role: roleEnum.optional().describe('"other" by default on create.'),
  equity: krOrNull.describe('Egenkapital of the whole company, kr.'),
  annualResult: krOrNull.describe('Årsresultat of the whole company, kr.'),
  accountsYear: z.number().int().min(1900).max(2100).nullable().optional().describe('The year equity and annualResult are from.'),
  taxValue: z.number().min(0).nullable().optional().describe('Skattemessig formuesverdi of the whole company per 1 January, kr.'),
  value: z.number().min(0).nullable().optional().describe('The user\'s own estimate of the whole company\'s value, kr (replaces egenkapital in net worth).'),
  dividend: z.number().min(0).nullable().optional().describe('Planned dividend from the whole company, kr (not for an ENK). Needs dividendMonth to count.'),
  dividendMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional().describe('The month the planned dividend is paid, YYYY-MM. The user\'s part, after tax, is added to that month\'s budget income.'),
  shielding: z.number().min(0).nullable().optional().describe('The user\'s skjermingsfradrag on their own shares in this company for the dividend\'s year, kr.'),
  ownedByMePct: pct.optional().describe('The user\'s own share, %. Other owners: edit_companies action set_ownership.'),
  yearlyCost: z.number().min(0).nullable().optional().describe('What the company costs to run each year (accountant, auditor, fees), kr.'),
  hours: z.strictObject({
    rate: z.number().min(0).max(100_000).nullable().optional().describe('Hourly rate billed, kr.'),
    weeks: z.number().min(0).max(53).nullable().optional().describe('Weeks with billed work in a year.'),
    hoursPerWeek: z.number().min(0).max(100).nullable().optional().describe('Billed hours a week; unset = 37.5.'),
    salary: z.number().min(0).nullable().optional().describe('The owner\'s gross salary from the company, kr a year; unset = the salary page\'s gross.'),
    pensionPct: z.number().min(0).max(30).nullable().optional().describe('Employer pension on the owner\'s salary, %; unset = 2 (the OTP minimum).'),
  }).nullable().optional()
    .describe('Income from billed hours: only in a plan (planId) and only on an operating AS (form AS, role operating). Each key given changes that key, null clears it; hours null clears all. Figures in get_companies view plans.'),
  planId,
};

const ownerKey = z.string().min(1).describe('"me", a company id or an other owner\'s id.');
const companyKey = z.string().min(1).describe('The company\'s id.');

export const companiesArea: Area = {
  name: 'Selskaper',
  tools: [
    {
      kind: 'read',
      name: 'get_companies',
      title: 'Owned companies, dividends and plans',
      about: 'Owned companies (Formue → Selskaper): structure and owners, the wealth-tax base, planned dividends and their tax, and company plans.',
      purpose: 'structure, dividends, plans',
      views: [
        view({
          name: 'structure',
          line: 'each company with id, name, orgnr, form (AS, ENK, other), role, egenkapital, årsresultat and its year, formuesverdi per 1 January (taxValue), the user\'s own value estimate, '
            + 'its owners (ownedBy: "me", a company id or an other owner\'s id, with pct) and the user\'s direct share; other owners (name only). '
            + 'summary: value (the user\'s direct share, counted in net worth; a company owned through the user\'s holding is inside the holding\'s egenkapital and not counted again), '
            + 'wealthShares (formuesverdi of the unlisted shares before the 80 % valuation), wealthOther (an ENK at 100 %) and wealthTaxBase.',
          args: { planId },
          run: async ({ planId: plan }) => jsonResult(ownedCompaniesView((await getData()).blob, plan)),
          example: {},
        }),
        view({
          name: 'dividends',
          line: 'the planned dividends paid in `year`, step by step: payer, receiver, share, amount and the tax rule. group: tax free, the receiving company owns more than 90 % (same tax group). '
            + 'threePct: 3 % of the dividend is taxed at the corporate rate (fritaksmetoden). person: to the user, (amount − skjermingsfradrag) × the personal dividend rate. '
            + 'other: to another owner, not the user\'s tax. Also the user\'s net, what stays in each company, and the tax put off by owning through a holding. '
            + 'Plan dividends with edit_companies (owned_company dividend, dividendMonth, shielding).',
          args: { year, planId },
          run: async ({ year: y, planId: plan }) => jsonResult(companyDividendsView((await getData()).blob, y ?? new Date().getFullYear(), plan)),
          example: { year: 2026 },
        }),
        view({
          name: 'plans',
          line: 'the plans (Formue → Selskaper → Planer): copies of the company structure to change and compare with today. Each plan with its companies and figures beside today\'s: '
            + 'number of companies, the user\'s direct share value, the wealth-tax base, yearly running costs, the planned dividends in `year` (net to the user and all tax), '
            + 'and billed hours (revenue, the owner\'s salary after tax, result after tax). hours: each operating AS with billed hours, step by step for a full `year`: '
            + 'revenue, the salary cost, corporate tax, the salary after income tax (no other deductions), and the weeks: weeksInYear (after 5 weeks holiday and public holidays), '
            + 'breakEvenWeeks (pay the salary and running cost), profitWeeks, idleWeeks. Change a plan with edit_companies and its planId.',
          args: { year },
          run: async ({ year: y }) => jsonResult(companyPlansView((await getData()).blob, y ?? new Date().getFullYear())),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_companies',
      title: 'Change owned companies, owners, ownership and plans',
      about: 'Change owned companies (Formue → Selskaper): add or change a company, an other owner or a plan, and set who owns what. A planId changes that plan instead of today\'s structure.',
      purpose: 'companies, owners, ownership, plans',
      kinds: [
        recordKind({
          name: 'owned_company',
          line: 'a company the user owns. equity and annualResult are the whole company\'s; null clears a figure on update.',
          create: companyFields,
          update: { id: id('get_companies view structure'), ...companyFields },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertOwnedCompany(blob, input),
          example: { create: { name: 'Demo Eiendom AS', form: 'AS', role: 'property', equity: 600000, ownedByMePct: 100 }, update: { id: 'co-ops', dividend: 400000, dividendMonth: '2026-12' } },
        }),
        recordKind({
          name: 'company_owner',
          line: 'an owner of the user\'s companies who is not the user (a person or an outside company), name only. update renames it, so it needs name.',
          create: { name, planId },
          update: { id: id('get_companies view structure, otherOwners'), name, planId },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertCompanyOwner(blob, input),
          example: { create: { name: 'Demo Partner' }, update: { id: 'oo-1', name: 'Partner Holding AS' } },
        }),
        recordKind({
          name: 'company_plan',
          line: 'a plan: create copies today\'s structure under `name`; update renames it, so it needs name.',
          create: { name },
          update: { id: id('get_companies view plans'), name },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertCompanyPlan(blob, input),
          example: { create: { name: 'Alternative' }, update: { id: 'plan-1', name: 'Renamed plan' } },
        }),
      ],
      actions: [
        action({
          name: 'set_ownership',
          object: 'company_ownership',
          line: 'add or change an ownership line: `owner` owns `pct` % of `company`. Refused with a reason for a loop, an ENK owner or an ENK company. Owners above 100 % in total are scaled down to 100 % in the sums.',
          shape: { owner: ownerKey, company: companyKey, pct: pct.describe('The share, % (above 0, at most 100).'), planId },
          build: (blob, input) => setCompanyOwnership(blob, input),
          example: { owner: 'me', company: 'co-ops', pct: 50 },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'owned_company',
      line: 'a company and every ownership line to and from it.',
      keys: { id: recordId, planId },
      build: (blob, keys) => deleteOwnedCompany(blob, keys),
      example: { id: 'co-enk' },
    }),
    deleteKind({
      name: 'company_owner',
      line: 'an other owner and the shares they hold.',
      keys: { id: recordId, planId },
      build: (blob, keys) => deleteCompanyOwner(blob, keys),
      example: { id: 'oo-1' },
    }),
    deleteKind({
      name: 'company_ownership',
      line: 'the ownership line `owner` → `company`.',
      keys: { owner: ownerKey, company: companyKey, planId },
      build: (blob, keys) => removeCompanyOwnership(blob, keys),
      example: { owner: 'oo-1', company: 'co-ops' },
    }),
    deleteKind({
      name: 'company_plan',
      line: 'a plan; today\'s structure does not change.',
      keys: { id: recordId },
      build: (blob, keys) => deleteCompanyPlan(blob, keys),
      example: { id: 'plan-1' },
    }),
  ],
};
