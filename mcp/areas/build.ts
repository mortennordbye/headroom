// Turns the area files into MCP tools: one strict schema per tool (strict at
// every depth, no union at the top), one superRefine that checks what depends
// on the view or action, the description, the hints, and delete_record from
// every area's delete kinds. Also the server instructions.

import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { run } from '../tools/write';
import { errorResult } from '../util';
import type { Area, AreaTool, DeleteKind, Hints, ReadTool, Shape, SingleWriteTool, ToolResult, WriteTool } from './types';

type Args = Record<string, unknown>;
type Ctx = z.RefinementCtx;

/** A nested object sent as a JSON string is parsed first; anything else is left as it is. */
const fromJson = (v: unknown) => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return v;
  }
};
const nested = (shape: Shape) => z.preprocess(fromJson, z.strictObject(shape));

const isOptional = (s: z.ZodType) => s.safeParse(undefined).success;
const enumOf = (names: string[]) => z.enum(names as [string, ...string[]]);

/** The schema without its optional wrapper: one entry may take a key as optional that another needs. */
const base = (s: z.ZodType): z.ZodType => (s instanceof z.ZodOptional ? (s.unwrap() as z.ZodType) : s);

/** The rules of a field without its descriptions, to tell whether two schemas take the same values. */
const rules = (s: z.ZodType) => JSON.stringify(z.toJSONSchema(base(s), { unrepresentable: 'any' }), (k, v: unknown) => (k === 'description' ? undefined : v));

/**
 * The fields of both shapes, for the outer schema; a field is required only when
 * both require it. A field whose rules differ between create and update takes
 * what either takes (the superRefine then checks the action's own shape), so
 * neither action's rule refuses a value the other's shape allows.
 */
function merged(create: Shape, update: Shape): Shape {
  const out: Shape = {};
  for (const key of new Set([...Object.keys(update), ...Object.keys(create)])) {
    const c = create[key];
    const u = update[key];
    let s = u ?? c;
    // Update often only adds null (it clears the field): then it already takes all that create takes.
    const nullAdded = !!u && base(u) instanceof z.ZodNullable && !!c && rules((base(u) as z.ZodNullable<z.ZodType>).unwrap()) === rules(c);
    if (c && u && !nullAdded && rules(c) !== rules(u)) {
      const description = u.description ?? c.description;
      s = z.union([base(u), base(c)]);
      if (description) s = s.describe(description);
    }
    const required = !!c && !!u && !isOptional(c) && !isOptional(u);
    out[key] = required || isOptional(s) ? s : s.optional();
  }
  return out;
}

/** Flat arguments of several views or delete kinds in one object; a shared name must be the same schema. */
function flat(owner: string, shapes: Shape[]): Shape {
  const seen: Shape = {};
  const out: Shape = {};
  for (const shape of shapes) {
    for (const [key, s] of Object.entries(shape)) {
      if (seen[key] && base(seen[key]) !== base(s)) throw new Error(`${owner}: two entries take ${key} with different rules`);
      seen[key] = s;
      out[key] = isOptional(s) ? s : s.optional();
    }
  }
  return out;
}

/** Parse `value` with `schema`; its issues go on the top object under `path`. */
function check(ctx: Ctx, schema: z.ZodType, value: unknown, path: PropertyKey[]) {
  const r = schema.safeParse(value);
  if (!r.success) for (const i of r.error.issues) ctx.addIssue({ code: 'custom', message: i.message, path: [...path, ...i.path] });
}

/** The keys the entry takes, and the ones it needs: anything else is refused. */
function keysCheck(ctx: Ctx, v: Args, shape: Shape, what: string, selector: string) {
  for (const key of Object.keys(v)) {
    if (key !== selector && v[key] !== undefined && !(key in shape)) ctx.addIssue({ code: 'custom', message: `${what} does not take ${key}`, path: [key] });
  }
  for (const [key, s] of Object.entries(shape)) {
    if (v[key] === undefined && !isOptional(s)) ctx.addIssue({ code: 'custom', message: `${what} needs ${key}`, path: [key] });
  }
}


const pick = (v: Args, shape: Shape) => Object.fromEntries(Object.keys(shape).filter((k) => v[k] !== undefined).map((k) => [k, v[k]]));

async function guarded(f: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await f();
  } catch (e) {
    return errorResult(String((e as Error).message));
  }
}

// ── Read tools ───────────────────────────────────────────────────────────────

/** The default view: the old tool's of the same name, or the only one. */
const defaultViewOf = (t: ReadTool) => t.defaultView ?? (t.views.length === 1 ? t.views[0].name : undefined);

function readSchema(t: ReadTool) {
  const names = t.views.map((v) => v.name);
  const def = defaultViewOf(t);
  const viewField = names.length === 1
    ? enumOf(names).default(names[0]).describe('Leave out: this tool has one view.')
    : def ? enumOf(names).default(def).describe(`The view; default ${def}.`) : enumOf(names).describe('The view.');
  return z.strictObject({ view: viewField, ...flat(t.name, t.views.map((v) => v.args)) }).superRefine((v: Args, ctx) => {
    const view = t.views.find((x) => x.name === v.view);
    if (view) keysCheck(ctx, v, view.args, `view ${view.name}`, 'view');
  });
}

function readHandler(t: ReadTool) {
  return (args: Args) => {
    const view = t.views.find((x) => x.name === (args.view ?? defaultViewOf(t)))!;
    return guarded(() => view.run(pick(args, view.args)));
  };
}

// ── Write tools ──────────────────────────────────────────────────────────────

const CREATE = 'create';
const UPDATE = 'update';

function writeSchema(t: WriteTool) {
  const kinds = t.kinds ?? [];
  const actions = t.actions ?? [];
  const names = [...(kinds.length ? [CREATE, UPDATE] : []), ...actions.map((a) => a.name)];
  const shape: Shape = { action: enumOf(names).describe('What to do; each action takes its own nested object (see the description).') };
  for (const k of kinds) shape[k.name] = nested(merged(k.create, k.update)).optional().describe(k.line);
  for (const a of actions) {
    if (!a.object) continue;
    // Two actions may share an object (undo and restore both take revision): then it is one schema.
    const sharing = actions.filter((x) => x.object === a.object);
    if (sharing.some((x) => !isDeepStrictEqual(z.toJSONSchema(z.strictObject(x.shape ?? {})), z.toJSONSchema(z.strictObject(a.shape ?? {}))))) {
      throw new Error(`${t.name}: actions ${sharing.map((x) => x.name).join(', ')} share the object ${a.object} with different fields`);
    }
    shape[a.object] = nested(a.shape ?? {}).optional()
      .describe(sharing.length > 1 ? `For action ${sharing.map((x) => x.name).join(' or ')}.` : `For action ${a.name}: ${a.line}`);
  }
  const objects = Object.keys(shape).filter((k) => k !== 'action');
  return z.strictObject(shape).superRefine((v: Args, ctx) => {
    const sent = objects.filter((o) => v[o] !== undefined);
    if (v.action === CREATE || v.action === UPDATE) {
      const kind = kinds.find((k) => k.name === sent[0]);
      if (sent.length !== 1 || !kind) {
        ctx.addIssue({ code: 'custom', message: `${String(v.action)} takes exactly one object: ${kinds.map((k) => k.name).join(', ')}`, path: sent.length > 1 ? [sent[1]] : [] });
        return;
      }
      const obj = v[kind.name] as Args;
      if (v.action === CREATE && 'id' in obj) {
        ctx.addIssue({ code: 'custom', message: 'create takes no id (the server makes it); action update changes a record', path: [kind.name, 'id'] });
        return;
      }
      check(ctx, z.strictObject(v.action === CREATE ? kind.create : kind.update), obj, [kind.name]);
      return;
    }
    const a = actions.find((x) => x.name === v.action);
    if (!a) return;
    for (const o of sent) {
      if (o !== a.object) ctx.addIssue({ code: 'custom', message: `action ${a.name} does not take ${o}${a.object ? `; it takes ${a.object}` : ''}`, path: [o] });
    }
    if (a.object && v[a.object] === undefined && !a.mayOmit) ctx.addIssue({ code: 'custom', message: `action ${a.name} takes the object ${a.object}`, path: [a.object] });
  });
}

function writeHandler(t: WriteTool) {
  return async (args: Args): Promise<ToolResult> => {
    if (args.action === CREATE || args.action === UPDATE) {
      const kind = (t.kinds ?? []).find((k) => args[k.name] !== undefined)!;
      if (args.action === CREATE) {
        const input = { id: kind.newId(), create: true, ...z.strictObject(kind.create).parse(args[kind.name]) };
        const prepared = await kind.prepare?.(input);
        return run((blob) => kind.build(blob, input, prepared), (_blob, changes) => kind.warn?.(input, changes));
      }
      const { id, ...rest } = z.strictObject(kind.update).parse(args[kind.name]) as Args & { id: string };
      const input = { id, create: false, ...rest };
      const prepared = await kind.prepare?.(input);
      return run((blob) => kind.build(blob, input, prepared), (_blob, changes) => kind.warn?.(input, changes));
    }
    const a = (t.actions ?? []).find((x) => x.name === args.action)!;
    const input = a.object ? z.strictObject(a.shape ?? {}).parse(args[a.object] ?? {}) : {};
    if (a.call) return guarded(() => a.call!(input));
    const build = (blob: Parameters<NonNullable<typeof a.build>>[0]) => a.build!(blob, input);
    return run(a.guard ? a.guard(build) : build, (blob) => a.warn?.(blob));
  };
}

// ── Write tools with one action (fields at the top) ─────────────────────────

const singleSchema = (t: SingleWriteTool) => z.strictObject(t.shape);

function singleHandler(t: SingleWriteTool) {
  return (args: Args): Promise<ToolResult> => {
    const input = singleSchema(t).parse(args);
    if (t.call) return guarded(() => t.call!(input));
    return run((blob) => t.build!(blob, input), (_blob, changes) => t.warn?.(changes));
  };
}

// ── delete_record ────────────────────────────────────────────────────────────

export const DELETE_TOOL = 'delete_record';
/** Not idempotent: it replaces the bulk transaction delete, whose hint was not (rule 9: the most careful hint). */
const DELETE_HINTS: Hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

function deleteSchema(kinds: DeleteKind[]) {
  const names = kinds.map((k) => k.name);
  return z.strictObject({ kind: enumOf(names).describe('The kind of record.'), ...flat(DELETE_TOOL, kinds.map((k) => k.keys)) })
    .superRefine((v: Args, ctx) => {
      const kind = kinds.find((k) => k.name === v.kind);
      if (kind) keysCheck(ctx, v, kind.keys, `kind ${kind.name}`, 'kind');
    });
}

const keyList = (k: DeleteKind) => Object.entries(k.keys).map(([key, s]) => (isOptional(s) ? `${key}?` : key)).join(', ');

function deleteDescription(kinds: DeleteKind[]): string {
  return [
    `Delete by kind: ${kinds.map((k) => k.name.replace(/_/g, ' ')).join(', ')}. Each kind deletes one record unless its line says more. One tool for every delete, so one permission rule covers them all.`,
    'kind, with the keys it takes (? = optional); a key the kind does not take is refused:',
    ...kinds.map((k) => `- ${k.name} (${keyList(k)}): ${k.line}`),
    'Ids come from the area\'s read tool. Every delete returns rev; undo action undo with that rev brings the record back.',
    `Example: ${JSON.stringify({ kind: kinds[0].name, ...kinds[0].example })}`,
  ].join('\n');
}

// ── Descriptions ─────────────────────────────────────────────────────────────

const UNDO_LINE = 'Every write returns rev; undo action undo with that rev reverts it.';

export function describeTool(t: AreaTool, deletes: DeleteKind[] = []): string {
  const lines = [t.about];
  const undoLine = t.undoLine ?? UNDO_LINE;
  if (t.kind === 'single') {
    if (t.notes) lines.push(t.notes);
    if (undoLine) lines.push(undoLine);
    lines.push(`Example: ${JSON.stringify(t.example)}`);
    return lines.join('\n');
  }
  if (t.kind === 'read') {
    const first = t.views[0];
    if (t.views.length === 1) {
      lines.push(first.line);
      if (t.notes) lines.push(t.notes);
      lines.push(`Example: ${JSON.stringify(first.example)}`);
      return lines.join('\n');
    }
    const def = defaultViewOf(t);
    lines.push(def ? `view (default ${def}):` : 'view:');
    for (const v of t.views) lines.push(`- ${v.name}: ${v.line}`);
    if (t.notes) lines.push(t.notes);
    lines.push(`Example: ${JSON.stringify({ view: first.name, ...first.example })}`);
    return lines.join('\n');
  }
  const kinds = t.kinds ?? [];
  lines.push('action, each with its one nested object:');
  if (kinds.length) {
    const names = kinds.map((k) => k.name).join(', ');
    lines.push(`- create (one of ${names}): add a record; no id, the result has the new one.`);
    lines.push(`- update (one of ${names}, with its id): only the given fields change.`);
  }
  for (const a of t.actions ?? []) lines.push(`- ${a.name}${a.object ? ` (${a.object}${a.mayOmit ? ', may be left out' : ''})` : ''}: ${a.line}`);
  if (kinds.length) {
    lines.push('Objects:');
    for (const k of kinds) lines.push(`- ${k.name}: ${k.line}`);
  }
  if (t.notes) lines.push(t.notes);
  const ours = deletes.filter((d) => kinds.some((k) => k.name === d.name) || (t.actions ?? []).some((a) => a.object === d.name));
  if (ours.length) lines.push(`Delete with ${DELETE_TOOL} (kind ${ours.map((d) => d.name).join(', ')}).${undoLine ? ` ${undoLine}` : ''}`);
  else if (undoLine) lines.push(undoLine);
  const example = kinds.length
    ? { action: CREATE, [kinds[0].name]: kinds[0].example.create }
    : { action: t.actions![0].name, ...(t.actions![0].object ? { [t.actions![0].object]: t.actions![0].example } : {}) };
  lines.push(`Example: ${JSON.stringify(example)}`);
  return lines.join('\n');
}

// ── The server ───────────────────────────────────────────────────────────────

export const allDeletes = (areas: Area[]) => areas.flatMap((a) => a.deletes ?? []);

/** Every area tool and delete_record, as the server registers them. */
export function areaTools(areas: Area[]) {
  const deletes = allDeletes(areas);
  const tools = areas.flatMap((area) => area.tools.map((t) => {
    if (t.kind === 'write') {
      for (const a of t.actions ?? []) if (a.guard && a.call) throw new Error(`${t.name} ${a.name}: a guard wraps build, not call`);
      for (const a of t.actions ?? []) {
        if (a.mayOmit && !Object.values(a.shape ?? {}).every(isOptional)) throw new Error(`${t.name} ${a.name}: an object with a required key cannot be left out`);
      }
    }
    if (t.kind === 'single' && !t.build === !t.call) throw new Error(`${t.name}: a one-action tool has build or call, not both or neither`);
    const meta = {
      ...(t.alwaysLoad ? { 'anthropic/alwaysLoad': true } : {}),
      ...(t.requiresUserInteraction ? { 'anthropic/requiresUserInteraction': true } : {}),
    };
    return {
      name: t.name,
      optIn: t.optIn,
      config: {
        title: t.title,
        description: describeTool(t, area.deletes),
        inputSchema: t.kind === 'read' ? readSchema(t) : t.kind === 'single' ? singleSchema(t) : writeSchema(t),
        annotations: { title: t.title, ...t.hints },
        ...(Object.keys(meta).length ? { _meta: meta } : {}),
      },
      handler: t.kind === 'read' ? readHandler(t) : t.kind === 'single' ? singleHandler(t) : writeHandler(t),
    };
  }));
  if (deletes.length) {
    tools.push({
      name: DELETE_TOOL,
      optIn: undefined,
      config: {
        title: 'Delete a record',
        description: deleteDescription(deletes),
        inputSchema: deleteSchema(deletes),
        annotations: { title: 'Delete a record', ...DELETE_HINTS },
      },
      handler: async (args: Args) => {
        const kind = deletes.find((k) => k.name === args.kind)!;
        const keys = pick(args, kind.keys);
        let prepared: unknown;
        try {
          prepared = await kind.prepare?.(keys);
        } catch (e) {
          return errorResult(String((e as Error).message));
        }
        return run((blob) => kind.build(blob, keys, prepared));
      },
    });
  }
  return tools;
}

/** Registers every area tool; returns the opt-in tools (market data), which the caller hides until the user turns them on. */
export function registerAreaTools(server: McpServer, areas: Area[]): RegisteredTool[] {
  const optIn: RegisteredTool[] = [];
  for (const t of areaTools(areas)) {
    const registered = server.registerTool(t.name, t.config, (args: Args) => t.handler(args));
    if (t.optIn) optIn.push(registered);
  }
  return optIn;
}

/** The server instructions: which tools cover which area (one line each), then the rules for every tool. */
export function serverInstructions(areas: Area[], rest: string[]): string {
  return [
    'Headroom: one person\'s finances in the Headroom app (Norwegian rules, amounts in kr). The tools by area (the app\'s page), each with what it covers:',
    ...areas.map((a) => `- ${a.name}: ${a.tools.map((t) => `${t.name} (${t.purpose})`).join(', ')}`),
    `- Every delete: ${DELETE_TOOL}, by kind (its description lists the kinds and their keys).`,
    ...rest,
  ].join('\n');
}
