// The tool tables of mcp/README.md, made from the area files (AREAS) and
// mapping.json, so the README cannot drift from the tools. readme.test.ts
// fails while the README is out of date; this script rewrites it:
//
//   npx tsx mcp/areas/readme.ts

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DELETE_TOOL, allDeletes } from './build';
import { AREAS } from './index';
import type { Area, AreaTool, DeleteKind } from './types';

export const README = join(import.meta.dirname, '..', 'README.md');
const MAPPING = join(import.meta.dirname, 'mapping.json');

interface MappingTool { name: string; old: { name: string; how: string }[] }

const code = (s: string) => `\`${s}\``;
const cell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
const row = (cells: string[]) => `| ${cells.map(cell).join(' | ')} |`;
const isOptional = (s: { safeParse(v: unknown): { success: boolean } }) => s.safeParse(undefined).success;

/** The delete kinds a write tool owns: those named like one of its record kinds or action objects. */
function ownedDeletes(t: AreaTool, deletes: DeleteKind[]): DeleteKind[] {
  if (t.kind !== 'write') return [];
  const names = [...(t.kinds ?? []).map((k) => k.name), ...(t.actions ?? []).map((a) => a.object)];
  return deletes.filter((d) => names.includes(d.name));
}

/** Each tool's delete kinds; an area's kind no tool owns goes on the area's first write tool. */
function deletesByTool(area: Area): Map<AreaTool, DeleteKind[]> {
  const deletes = area.deletes ?? [];
  const out = new Map(area.tools.map((t) => [t, ownedDeletes(t, deletes)]));
  const owned = new Set([...out.values()].flat());
  const rest = deletes.filter((d) => !owned.has(d));
  const first = area.tools.find((t) => t.kind !== 'read');
  if (rest.length && first) out.set(first, [...out.get(first)!, ...rest]);
  return out;
}

function kindOf(t: AreaTool): string {
  const kind = t.kind === 'read' ? 'read' : t.kind === 'single' ? 'write, one action' : 'write';
  return t.optIn ? `${kind}, off by default` : kind;
}

function entriesOf(t: AreaTool): string {
  if (t.kind === 'single') return 'none: its fields sit at the top';
  if (t.kind === 'read') {
    if (t.views.length === 1) return 'one view';
    return t.views.map((v) => `${code(v.name)}${v.name === t.defaultView ? ' (default)' : ''}`).join(', ');
  }
  const out: string[] = [];
  if (t.kinds?.length) out.push(`${code('create')}, ${code('update')} of ${t.kinds.map((k) => code(k.name)).join(', ')}`);
  for (const a of t.actions ?? []) out.push(a.object ? `${code(a.name)} (${code(a.object)})` : code(a.name));
  return out.join('; ');
}

const keyList = (d: DeleteKind) => Object.entries(d.keys).map(([key, s]) => code(isOptional(s) ? `${key}?` : key)).join(', ');

/** The table of every tool, and the table of the delete_record kinds with their keys. */
export function toolTables(areas: Area[]): string {
  const lines = [
    row(['Area', 'Tool', 'Kind', 'Covers', 'Views or actions', 'Delete kinds']),
    row(['---', '---', '---', '---', '---', '---']),
  ];
  for (const area of areas) {
    const deletes = deletesByTool(area);
    for (const t of area.tools) {
      lines.push(row([area.name, code(t.name), kindOf(t), t.purpose, entriesOf(t), deletes.get(t)!.map((d) => code(d.name)).join(', ')]));
    }
  }
  lines.push(row(['Every area', code(DELETE_TOOL), 'write', 'delete one record of any kind', `${code('kind')}, with the keys below`, 'all']));
  lines.push('', `${code(DELETE_TOOL)} kinds (\`?\` = optional key):`, '', row(['Kind', 'Keys', 'What it deletes']), row(['---', '---', '---']));
  for (const d of allDeletes(areas)) lines.push(row([code(d.name), keyList(d), d.line]));
  return lines.join('\n');
}

/** The view, action or kind names of each tool, to check what mapping.json says. */
function entryNames(areas: Area[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const t of areas.flatMap((a) => a.tools)) {
    const names = t.kind === 'read' ? t.views.map((v) => v.name)
      : t.kind === 'single' ? [] : [...(t.kinds ?? []).map((k) => k.name), ...(t.actions ?? []).map((a) => a.name)];
    out.set(t.name, new Set(names));
  }
  out.set(DELETE_TOOL, new Set(allDeletes(areas).map((d) => d.name)));
  return out;
}

/** mapping.json's "how" (written for the plan) as the call that does the same now. */
function newCall(tool: string, how: string, entries: Map<string, Set<string>>): string {
  const need = (name: string) => {
    if (!entries.get(tool)?.has(name)) throw new Error(`mapping.json: ${tool} has no ${name} ("${how}")`);
    return code(name);
  };
  if (!entries.has(tool)) throw new Error(`mapping.json: no tool ${tool}`);
  let m: RegExpExecArray | null;
  if ((m = /^view: (\w+)$/.exec(how))) return `${code(tool)} view ${need(m[1])}`;
  if (how.startsWith('—')) return code(tool);
  if ((m = /^action: (\w+(?: \/ \w+)*)(?: · (\w+))?/.exec(how))) {
    const actions = m[1].split(' / ').map(need).join(' or ');
    return `${code(tool)} action ${actions}${m[2] ? ` (${code(m[2])})` : ''}`;
  }
  if ((m = /^(create|update|create \/ update) · (\w+)/.exec(how))) {
    need(m[2]);
    const actions = m[1].split(' / ').map(code).join(' or ');
    return `${code(tool)} action ${actions} (${code(m[2])})`;
  }
  if ((m = /^kind: (\w+) · ([\w ,+]+?)(?: \(|$)/.exec(how))) {
    const keys = m[2].split(/\s*[+,]\s*/).map(code).join(', ');
    return `${code(tool)} kind ${need(m[1])} (${keys})`;
  }
  throw new Error(`mapping.json: cannot read "${how}" of ${tool}`);
}

/** Every old tool (before the area tools), sorted by name, with the call that does the same now. */
export function oldToolTable(areas: Area[], mapping: MappingTool[]): string {
  const entries = entryNames(areas);
  const rows = mapping.flatMap((t) => t.old.map((o) => [o.name, newCall(t.name, o.how, entries)] as const))
    .sort(([a], [b]) => a.localeCompare(b));
  return [row(['Old tool', 'Now']), row(['---', '---']), ...rows.map(([old, now]) => row([code(old), now]))].join('\n');
}

const BLOCKS = {
  tools: () => toolTables(AREAS),
  'old-tools': () => oldToolTable(AREAS, JSON.parse(readFileSync(MAPPING, 'utf8')) as MappingTool[]),
};

/** The README with each generated block (between its BEGIN and END lines) made again. */
export function withTables(readme: string): string {
  let out = readme;
  for (const [name, make] of Object.entries(BLOCKS)) {
    const begin = `<!-- BEGIN ${name}: made by npx tsx mcp/areas/readme.ts, do not edit -->`;
    const end = `<!-- END ${name} -->`;
    const from = out.indexOf(begin);
    const to = out.indexOf(end);
    if (from < 0 || to < from) throw new Error(`mcp/README.md: no "${begin}" ... "${end}" block`);
    out = `${out.slice(0, from + begin.length)}\n${make()}\n${out.slice(to)}`;
  }
  return out;
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  writeFileSync(README, withTables(readFileSync(README, 'utf8')));
}
