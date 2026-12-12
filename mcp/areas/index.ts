// The areas that use the area format, and the server instructions made from
// them. Areas not moved yet keep their old tools in mcp/tools/ (the list is in
// mapping.json; areas.test.ts checks the two together).

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAreaTools, serverInstructions } from './build';
import { assetsArea } from './assets';
import { budgetArea } from './budget';
import { companiesArea } from './companies';
import { companyModelArea } from './companyModel';
import { debtsArea } from './debts';
import { housingArea } from './housing';
import { incomeArea } from './income';
import { monthlyWorkArea } from './monthlyWork';
import { pensionArea } from './pension';
import { savingsArea } from './savings';
import { simulateArea } from './simulate';
import { transactionsArea } from './transactions';
import type { Area } from './types';

export const AREAS: Area[] = [
  monthlyWorkArea, budgetArea, transactionsArea, savingsArea, debtsArea, incomeArea, housingArea, assetsArea, pensionArea,
  companiesArea, companyModelArea, simulateArea,
];

/** The plan's steps done so far: old tools of a later step (mapping.json) are still registered as they are. */
export const MOVED_THROUGH_STEP = 4;

/** The rules for every tool, old and new, after the list of area tools. Old tools are named as they are. */
const RULES = [
  'The other areas still have one tool per read or change (get_*, update_*, set_* and a few more); each says what it covers.',
  'Read before you write: take ids from the area\'s read tool, never guess them. Pass each action\'s fields in its own nested object, never at the top; '
    + `a tool with one action (${AREAS.flatMap((a) => a.tools).filter((t) => t.kind === 'single').map((t) => t.name).join(', ')}) has no action field and takes its fields at the top.`,
  'A write changes only the fields given and returns rev. undo_change with that rev reverts that one write (a delete too); restore_revision rolls the whole data back to a past revision (list_history lists them).',
  'Undo cannot reverse disconnect_bank, set_bank_auto_sync (a server setting) or the market imports (import_listings, import_sales; shown only when market data is on). sync_bank makes two revisions: the bank rows, then their categories.',
  'Call monthly_work action run only when the user asks for it, or when a write is refused because a monthly posting is due (the refusal says so). A due posting in a read is not a reason to run it.',
];

export const INSTRUCTIONS = serverInstructions(AREAS, RULES);

export function registerAreas(server: McpServer) {
  registerAreaTools(server, AREAS);
}
