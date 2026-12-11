// Companies the user owns (Formue → Selskaper): read the structure with the
// user's share and the wealth-tax base, and change companies, other owners and
// who owns what. Thin zod wrappers over the builders in mcp/companies.ts.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getData } from '../client';
import { jsonResult, errorResult } from '../util';
import {
  COMPANY_FORMS, COMPANY_ROLES, ownedCompaniesView, upsertOwnedCompany, deleteOwnedCompany,
  upsertCompanyOwner, deleteCompanyOwner, setCompanyOwnership, removeCompanyOwnership, companyDividendsView,
  companyPlansView, upsertCompanyPlan, deleteCompanyPlan,
} from '../companies';
import type { CompanyForm, CompanyRole } from '../../src/lib/companies';
import { run } from './write';

const readWrite = { readOnlyHint: false, openWorldHint: false } as const;
const formEnum = z.enum(COMPANY_FORMS as [CompanyForm, ...CompanyForm[]]);
const roleEnum = z.enum(COMPANY_ROLES as [CompanyRole, ...CompanyRole[]]);
const krOrNull = z.number().nullable().optional();
const pct = z.number().gt(0).max(100);
const planId = z.string().min(1).optional().describe('Change this plan (id from get_company_plans) instead of today\'s structure. A plan changes nothing in net worth.');

export function registerCompaniesTools(server: McpServer) {
  server.registerTool(
    'get_owned_companies',
    {
      title: 'Owned companies and who owns what',
      description:
        'The companies the user owns (Formue → Selskaper): each company with id, name, orgnr, form (AS, ENK, other), role, egenkapital, årsresultat and its year, ' +
        'formuesverdi per 1 January (taxValue), the user\'s own value estimate, its owners (`ownedBy`: "me", a company id or an other owner\'s id, with pct) and the user\'s direct share. ' +
        'Other owners (name only). `summary`: value (the user\'s direct share, counted in net worth; a company owned through the user\'s holding is inside the holding\'s egenkapital and not counted again), ' +
        'wealthShares (formuesverdi of the unlisted shares before the 80 % valuation), wealthOther (an ENK at 100 %) and wealthTaxBase.',
      inputSchema: { planId: z.string().min(1).optional().describe('Read this plan\'s structure (id from get_company_plans) instead of today\'s.') },
      annotations: { title: 'Owned companies', readOnlyHint: true, openWorldHint: false },
    },
    async ({ planId: plan }) => {
      try {
        return jsonResult(ownedCompaniesView((await getData()).blob, plan));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_company_dividends',
    {
      title: 'Planned dividends through the companies',
      description:
        'The planned dividends paid in a year (default this year), step by step: payer, receiver, share, amount and the tax rule. ' +
        'group: tax free, the receiving company owns more than 90 % (same tax group). threePct: 3 % of the dividend is taxed at the corporate rate (fritaksmetoden). ' +
        'person: to the user, (amount − skjermingsfradrag) × the personal dividend rate. other: to another owner, not the user\'s tax. ' +
        'Also the user\'s net, what stays in each company, and the tax put off by owning through a holding. Plan dividends with upsert_owned_company (dividend, dividendMonth, shielding).',
      inputSchema: {
        year: z.number().int().min(2000).max(2100).optional(),
        planId: z.string().min(1).optional().describe('The dividends in this plan (id from get_company_plans) instead of today\'s structure.'),
      },
      annotations: { title: 'Planned dividends', readOnlyHint: true, openWorldHint: false },
    },
    async ({ year, planId: plan }) => {
      try {
        return jsonResult(companyDividendsView((await getData()).blob, year ?? new Date().getFullYear(), plan));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'upsert_owned_company',
    {
      title: 'Create or update an owned company',
      description:
        'Without id: create a company (name required; form AS by default, role other). With id (from get_owned_companies): change only the provided fields; null clears a figure. ' +
        'equity and annualResult are the whole company\'s, taxValue its formuesverdi per 1 January, value the user\'s own estimate of the whole company (replaces egenkapital in net worth). ' +
        'ownedByMePct sets the user\'s own share. An ENK is always owned by the user alone at 100 % and owns nothing. Other owners: set_company_ownership.',
      inputSchema: {
        id: z.string().min(1).optional(),
        name: z.string().min(1).max(80).optional(),
        orgnr: z.string().nullable().optional().describe('Organisation number, 9 digits with a valid check digit.'),
        form: formEnum.optional(),
        role: roleEnum.optional(),
        equity: krOrNull.describe('Egenkapital of the whole company, kr.'),
        annualResult: krOrNull.describe('Årsresultat of the whole company, kr.'),
        accountsYear: z.number().int().min(1900).max(2100).nullable().optional().describe('The year equity and annualResult are from.'),
        taxValue: z.number().min(0).nullable().optional().describe('Skattemessig formuesverdi of the whole company per 1 January, kr.'),
        value: z.number().min(0).nullable().optional().describe('The user\'s own estimate of the whole company\'s value, kr.'),
        dividend: z.number().min(0).nullable().optional().describe('Planned dividend from the whole company, kr (not for an ENK). Needs dividendMonth to count.'),
        dividendMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional().describe('The month the planned dividend is paid, YYYY-MM. The user\'s part, after tax, is added to that month\'s budget income.'),
        shielding: z.number().min(0).nullable().optional().describe('The user\'s skjermingsfradrag on their own shares in this company for the dividend\'s year, kr.'),
        ownedByMePct: pct.optional().describe('The user\'s own share, %.'),
        yearlyCost: z.number().min(0).nullable().optional().describe('What the company costs to run each year (accountant, auditor, fees), kr.'),
        planId,
      },
      annotations: { title: 'Create or update an owned company', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    ({ id, ...rest }) => run((blob) => upsertOwnedCompany(blob, { id: id ?? crypto.randomUUID(), create: !id, ...rest })),
  );

  server.registerTool(
    'delete_owned_company',
    {
      title: 'Delete an owned company',
      description: 'Remove a company and every ownership line to and from it (id from get_owned_companies).',
      inputSchema: { id: z.string().min(1), planId },
      annotations: { title: 'Delete an owned company', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteOwnedCompany(blob, args)),
  );

  server.registerTool(
    'upsert_company_owner',
    {
      title: 'Create or rename an other owner',
      description: 'An owner of the user\'s companies who is not the user (a person or an outside company), name only. Without id: create. With id: rename.',
      inputSchema: { id: z.string().min(1).optional(), name: z.string().min(1).max(80), planId },
      annotations: { title: 'Create or rename an other owner', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    ({ id, name, planId: plan }) => run((blob) => upsertCompanyOwner(blob, { id: id ?? crypto.randomUUID(), create: !id, name, planId: plan })),
  );

  server.registerTool(
    'delete_company_owner',
    {
      title: 'Delete an other owner',
      description: 'Remove an other owner and the shares they hold (id from get_owned_companies otherOwners).',
      inputSchema: { id: z.string().min(1), planId },
      annotations: { title: 'Delete an other owner', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteCompanyOwner(blob, args)),
  );

  server.registerTool(
    'set_company_ownership',
    {
      title: 'Set who owns a share of a company',
      description:
        'Add or change an ownership line: `owner` ("me", a company id or an other owner\'s id) owns `pct` % of `company`. ' +
        'Refused with a reason when it would make a loop, when the owner is an ENK, or when the company is an ENK. Owners above 100 % in total are allowed and scaled down to 100 % in the sums.',
      inputSchema: { owner: z.string().min(1), company: z.string().min(1), pct, planId },
      annotations: { title: 'Set company ownership', ...readWrite, destructiveHint: false, idempotentHint: true },
    },
    (args) => run((blob) => setCompanyOwnership(blob, args)),
  );

  server.registerTool(
    'remove_company_ownership',
    {
      title: 'Remove an ownership line',
      description: 'Remove the line `owner` → `company` (ids as in set_company_ownership).',
      inputSchema: { owner: z.string().min(1), company: z.string().min(1), planId },
      annotations: { title: 'Remove company ownership', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => removeCompanyOwnership(blob, args)),
  );

  server.registerTool(
    'get_company_plans',
    {
      title: 'Planned company structures',
      description:
        'The user\'s plans (Formue → Selskaper → Planer): copies of the company structure to change and compare with today. ' +
        'Each plan with its companies and figures beside today\'s: number of companies, the user\'s direct share value, the wealth-tax base, yearly running costs, and the planned dividends in `year` (net to the user and all tax). ' +
        'Plans change nothing in net worth. Change a plan with the company tools and their planId.',
      inputSchema: { year: z.number().int().min(2000).max(2100).optional() },
      annotations: { title: 'Company plans', readOnlyHint: true, openWorldHint: false },
    },
    async ({ year }) => {
      try {
        return jsonResult(companyPlansView((await getData()).blob, year ?? new Date().getFullYear()));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'upsert_company_plan',
    {
      title: 'Create or rename a company plan',
      description: 'Without id: create a plan named `name` as a copy of today\'s structure. With id (from get_company_plans): rename it.',
      inputSchema: { id: z.string().min(1).optional(), name: z.string().min(1).max(80) },
      annotations: { title: 'Create or rename a company plan', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    ({ id, name }) => run((blob) => upsertCompanyPlan(blob, { id: id ?? crypto.randomUUID(), create: !id, name })),
  );

  server.registerTool(
    'delete_company_plan',
    {
      title: 'Delete a company plan',
      description: 'Remove a plan (id from get_company_plans). Today\'s structure does not change.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a company plan', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteCompanyPlan(blob, args)),
  );
}
