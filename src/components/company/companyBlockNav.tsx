import { Fragment, createContext, useContext, type ReactNode } from 'react';

/** Shared state and helpers for the company panel's folded blocks (CompanyBlocks.tsx). */

export interface BlockNav {
  isOpen: (id: string) => boolean;
  setOpen: (id: string, open: boolean) => void;
  /** Open a block and bring it into view; with `field`, focus the input marked data-guide-field={field} in it. */
  reveal: (id: string, field?: string) => void;
}

export const BlockNavContext = createContext<BlockNav | null>(null);

/** The block controls; outside a provider every block works on its own state. */
export function useBlockNav(): BlockNav | null {
  return useContext(BlockNavContext);
}

/** The numbered blocks, in the order of the page: the one source of every block number. */
const BLOCKS = [
  'company-accounts', 'quick', 'guide', 'people', 'hours', 'costs', 'start', 'result', 'flow', 'cash', 'money', 'owners', 'yourHour', 'whatIf', 'pay', 'calc',
] as const;
export type CompanyBlockId = (typeof BLOCKS)[number];
export const blockNo = (id: CompanyBlockId) => BLOCKS.indexOf(id) + 1;

export const blockDomId = (id: string) => `company-block-${id}`;

/** A translated template with each {key} replaced by a node, so a number can carry its own style. */
export function fill(template: string, values: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && m[1] in values ? <Fragment key={i}>{values[m[1]]}</Fragment> : part;
  });
}

