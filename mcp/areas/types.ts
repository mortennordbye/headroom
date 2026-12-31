// The area format: each area file lists its tools, views, actions and record
// kinds as data. build.ts turns them into MCP tools, the delete_record kinds
// and the server instructions. A new feature changes one area file.

import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import type { FieldChange } from '../util';

export type Shape = Record<string, z.ZodType>;
type Out<S extends Shape> = z.output<z.ZodObject<S>>;
type Args = Record<string, unknown>;
export type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
export type Build = (blob: ExportPayload) => FieldChange[];
/** A write guard: wraps the build, and throws (nothing saved) when the write must wait. */
export type Guard = (build: Build) => Build;

/** Set by hand on every tool (rule 9): the most careful hint of the old tools it replaces. */
export interface Hints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

/** One view of a read tool: its flat arguments (required = not optional) and the read. */
export interface View {
  name: string;
  /** One line in the tool's description. */
  line: string;
  args: Shape;
  run(args: Args): Promise<ToolResult>;
  /** Arguments of a working call, without `view`. */
  example: Args;
}

/** A record kind of a write tool, made with action create and changed with action update. */
export interface RecordKind {
  /** The nested object's name, and the kind in delete_record. */
  name: string;
  line: string;
  /** Today's add_ shape: no id. */
  create: Shape;
  /** Today's update_ shape: id required. */
  update: Shape;
  newId: () => string;
  /** A lookup outside the data before the write (for example the policy rate); its result is the build's third argument. */
  prepare?(input: Args & { id: string; create: boolean }): Promise<unknown>;
  build(blob: ExportPayload, input: Args & { id: string; create: boolean }, prepared?: unknown): FieldChange[];
  /** A warning in the result, from the input and the changes of the write. */
  warn?(input: Args & { create: boolean }, changes: FieldChange[]): string | undefined;
  example: { create: Args; update: Args };
}

/** Any other write action: one nested object (or none) and the write. */
export interface Action {
  name: string;
  line: string;
  /** The nested object's name; omitted when the action takes no fields. */
  object?: string;
  shape?: Shape;
  /**
   * The object may be left out (the action then gets {}). Only for an action that
   * runs without any field; every key of its shape must then be optional.
   */
  mayOmit?: boolean;
  guard?: Guard;
  /** One revision-checked write. */
  build?(blob: ExportPayload, input: Args): FieldChange[];
  /** With build: a warning in the result, from the data after the write. */
  warn?(blob: ExportPayload): string | undefined;
  /** For an action that does more than build (a lookup before the write). */
  call?(input: Args): Promise<ToolResult>;
  /** The nested object of a working call. */
  example?: Args;
}

/** A kind of delete_record: the keys it takes (required = not optional) and the write. */
export interface DeleteKind {
  name: string;
  line: string;
  keys: Shape;
  /** A lookup outside the data before the write (for example the bank status); its result is the build's third argument. */
  prepare?(keys: Args): Promise<unknown>;
  build(blob: ExportPayload, keys: Args, prepared?: unknown): FieldChange[];
  example: Args;
}

interface ToolBase {
  name: string;
  title: string;
  /** The first sentence: the words a search needs. */
  about: string;
  /** For the server instructions: what the tool covers, in a few words. */
  purpose: string;
  /** Rules that hold for the whole tool, after the per-action lines. */
  notes?: string;
  /** The line on undo after the notes; '' when the notes say it (a tool undo cannot reverse). Default: every write returns rev. */
  undoLine?: string;
  hints: Hints;
  /** _meta: loaded up front in Claude Code (rule 13), or always asks the user first (rule 11). */
  alwaysLoad?: true;
  requiresUserInteraction?: true;
  /** Hidden until the user turns the feature on (registerAreas returns these tools). */
  optIn?: 'market';
}
export interface ReadTool extends ToolBase {
  kind: 'read';
  /** The view of the old tool with the same name; none when no old tool had it. A tool with one view has it as the default. */
  defaultView?: string;
  views: View[];
}
export interface WriteTool extends ToolBase {
  kind: 'write';
  kinds?: RecordKind[];
  actions?: Action[];
}
/** A write tool with one action (rule 1): no action field, its fields sit at the top. */
export interface SingleWriteTool extends ToolBase {
  kind: 'single';
  shape: Shape;
  /** One revision-checked write. */
  build?(blob: ExportPayload, input: Args): FieldChange[];
  /** With build: a warning in the result, from the changes of the write. */
  warn?(changes: FieldChange[]): string | undefined;
  /** For a tool that does not write the finance data (a server action). */
  call?(input: Args): Promise<ToolResult>;
  /** The arguments of a working call. */
  example: Args;
}
export type AreaTool = ReadTool | WriteTool | SingleWriteTool;

export interface Area {
  name: string;
  tools: AreaTool[];
  deletes?: DeleteKind[];
}

/** The id key of delete_record: one schema, shared by every kind that takes an id. */
export const recordId = z.string().min(1).describe('The record\'s id, from the area\'s read tool.');

/** The month key of delete_record: one schema, shared by every kind that takes a month. */
export const recordMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe("The month 'YYYY-MM', from the area's read tool.");

/** The confirm key of delete_record: one schema, shared by every kind that deletes more than one record. */
export const confirmKey = z.literal(true).describe('true once the user has agreed to a delete of many records (see the kind).');

/** A record's fields without the create flag, for a builder that stores what it gets. */
export const fieldsOf = <T extends { create: boolean }>({ create: _create, ...rest }: T): Omit<T, 'create'> => rest;

// Typed constructors: the build gets the parsed object of its own shape.

export const view = <S extends Shape>(v: Omit<View, 'args' | 'run'> & { args: S; run(args: Out<S>): Promise<ToolResult> }): View => v;

export const recordKind = <C extends Shape, U extends Shape>(
  k: Omit<RecordKind, 'create' | 'update' | 'prepare' | 'build'> & {
    create: C;
    update: U;
    prepare?(input: (Out<C> & { id: string; create: true }) | (Out<U> & { id: string; create: false })): Promise<unknown>;
    build(blob: ExportPayload, input: (Out<C> & { id: string; create: true }) | (Out<U> & { id: string; create: false }), prepared?: unknown): FieldChange[];
  },
): RecordKind => k;

export const action = <S extends Shape>(
  a: Omit<Action, 'shape' | 'build' | 'call'> & {
    shape: S;
    build?(blob: ExportPayload, input: Out<S>): FieldChange[];
    call?(input: Out<S>): Promise<ToolResult>;
  },
): Action => a;

export const singleTool = <S extends Shape>(
  t: Omit<SingleWriteTool, 'shape' | 'build' | 'call'> & {
    shape: S;
    build?(blob: ExportPayload, input: Out<S>): FieldChange[];
    call?(input: Out<S>): Promise<ToolResult>;
  },
): SingleWriteTool => t;

export const deleteKind = <S extends Shape>(
  d: Omit<DeleteKind, 'keys' | 'prepare' | 'build'> & {
    keys: S;
    prepare?(keys: Out<S>): Promise<unknown>;
    build(blob: ExportPayload, keys: Out<S>, prepared?: unknown): FieldChange[];
  },
): DeleteKind => d;
