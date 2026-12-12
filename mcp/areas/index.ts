// The areas, and the server instructions made from them. Every MCP tool is an
// area tool (mapping.json lists the old tool each one replaces; areas.test.ts
// checks the two together).

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAreaTools, serverInstructions } from './build';
import { assetsArea } from './assets';
import { bankArea } from './bank';
import { budgetArea } from './budget';
import { companiesArea } from './companies';
import { companyModelArea } from './companyModel';
import { debtsArea } from './debts';
import { forecastArea } from './forecast';
import { historyArea } from './history';
import { housingArea } from './housing';
import { importArea } from './importData';
import { incomeArea } from './income';
import { marketArea } from './market';
import { monthlyWorkArea } from './monthlyWork';
import { overviewArea } from './overview';
import { pensionArea } from './pension';
import { rawDataArea } from './rawData';
import { savingsArea } from './savings';
import { settingsArea } from './settings';
import { simulateArea } from './simulate';
import { transactionsArea } from './transactions';
import type { Area } from './types';

export const AREAS: Area[] = [
  overviewArea, monthlyWorkArea, budgetArea, transactionsArea, savingsArea, debtsArea, incomeArea, housingArea, assetsArea, pensionArea,
  forecastArea, companiesArea, companyModelArea, simulateArea, settingsArea, bankArea, importArea, historyArea, rawDataArea, marketArea,
];

/** The plan's steps done so far: every old tool of these steps (mapping.json) is an area tool now. */
export const MOVED_THROUGH_STEP = 5;

/** The rules for every tool, after the list of tools. */
const RULES = [
  'Read before you write: ids come from the area\'s read tool (each id field says which view), never guess them. Pass each action\'s fields in its own nested object, never at the top; '
    + `a tool with one action (${AREAS.flatMap((a) => a.tools).filter((t) => t.kind === 'single').map((t) => t.name).join(', ')}) has no action field and takes its fields at the top.`,
  'A write changes only the fields given and returns rev. undo action undo with that rev reverts that one write (a delete too); undo action restore rolls the whole data back to a past revision (get_history view revisions lists them).',
  'Undo cannot reverse disconnect_bank, bank action set_auto_sync (a server setting) or import_market_data (the server\'s market store). bank action sync makes up to two revisions, the bank rows and then their categories; its result says in undo which revs to undo.',
  'Call monthly_work action run only when the user asks for it, or when a write is refused because a monthly posting is due (the refusal says so). A due posting in a read is not a reason to run it.',
];

export const INSTRUCTIONS = serverInstructions(AREAS, RULES);

/** Registers every area tool; returns the market tools, which start hidden (see syncMarketTools). */
export function registerAreas(server: McpServer): RegisteredTool[] {
  return registerAreaTools(server, AREAS);
}
