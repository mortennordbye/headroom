// mcp/README.md's tool tables must be the ones the area files and mapping.json
// make now. Renders only; no server.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { README, withTables } from './readme';

describe('mcp/README.md', () => {
  it('has the tool tables of the area files and mapping.json (npx tsx mcp/areas/readme.ts writes them)', () => {
    const readme = readFileSync(README, 'utf8');
    expect(readme, 'the README tables are out of date: run npx tsx mcp/areas/readme.ts').toBe(withTables(readme));
  });
});
