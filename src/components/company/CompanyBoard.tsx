import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import {
  ReactFlow, Background, Controls, Handle, Position, MarkerType,
  type Node, type Edge, type NodeProps, type NodeChangeset, type Connection, type IsValidConnection,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import './companyBoard.css';
import { Building2, User, UserRound } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import {
  ME_ID, boardPositions, possibleOwners, freePct, setOwnership, removeOwnership, placeBoxes, ownedPct, companyValue,
  type CompaniesState,
} from '../../lib/company/companies';

type BoxKind = 'me' | 'company' | 'other';
type BoxData = { kind: BoxKind; name: string; tag: string; sub: string; source: boolean };
type BoxNode = Node<BoxData, 'box'>;

function Box({ data, selected }: NodeProps<BoxNode>) {
  const Icon = data.kind === 'company' ? Building2 : data.kind === 'me' ? UserRound : User;
  return (
    <div className="company-box" data-kind={data.kind} data-selected={selected ? 'true' : undefined}>
      {data.kind === 'company' && <Handle type="target" position={Position.Top} />}
      <div className="flex items-center gap-1.5 min-w-0">
        <Icon size={13} strokeWidth={1.75} aria-hidden className="shrink-0" style={{ color: data.kind === 'company' ? 'var(--brass)' : 'var(--accent)' }} />
        <span className="text-[13px] font-medium truncate" style={{ color: 'var(--text-1)' }}>{data.name}</span>
        {data.tag && <span className="ml-auto text-[10px] font-medium px-1 rounded shrink-0" style={{ background: 'var(--surface-5)', color: 'var(--text-2)' }}>{data.tag}</span>}
      </div>
      {data.sub && <div className="text-[11px] font-mono mt-1 truncate" style={{ color: 'var(--text-3)' }}>{data.sub}</div>}
      {data.source && <Handle type="source" position={Position.Bottom} />}
    </div>
  );
}

const NODE_TYPES = { box: Box };

/**
 * Formue → Selskaper, board view: the user, the companies and other owners as
 * boxes, ownership as lines with the share on them. Drag a box to move it
 * (saved), drag from a box's lower dot to a company to add an owner line,
 * select a line and press Delete to remove it, click a company to edit it.
 */
export default function CompanyBoard({ state, setState, selectedId, onSelect, myValue, nameOf }: {
  state: CompaniesState;
  setState: Dispatch<SetStateAction<CompaniesState>>;
  selectedId?: string;
  onSelect: (id: string) => void;
  /** The user's direct share of the value, kr, shown in the user's box. */
  myValue: number;
  /** Display name of a box by id. */
  nameOf: (id: string) => string;
}) {
  const { t, formatCurrencyShort } = useFinance();
  const c = t.companiesPage;

  const derived = useMemo((): BoxNode[] => {
    const pos = boardPositions(state);
    const me: BoxNode = {
      id: ME_ID, type: 'box', position: pos[ME_ID], deletable: false,
      data: { kind: 'me', name: c.you, tag: '', sub: formatCurrencyShort(myValue), source: true },
    };
    const companies = state.companies.map((co): BoxNode => ({
      id: co.id, type: 'box', position: pos[co.id], deletable: false, selected: co.id === selectedId,
      data: {
        kind: 'company', name: co.name || c.newCompany, tag: c.forms[co.form],
        sub: co.value !== undefined ? formatCurrencyShort(co.value) : co.equity !== undefined ? `${c.equityShort} ${formatCurrencyShort(companyValue(co))}` : '',
        source: co.form !== 'ENK',
      },
    }));
    const others = state.others.map((o): BoxNode => ({
      id: o.id, type: 'box', position: pos[o.id], deletable: false,
      data: { kind: 'other', name: o.name || c.newPerson, tag: '', sub: c.otherOwner, source: true },
    }));
    return [me, ...companies, ...others].map((n) => ({ ...n, ariaLabel: [n.data.name, n.data.tag, n.data.sub].filter(Boolean).join(', ') }));
  }, [state, selectedId, c, formatCurrencyShort, myValue]);

  // React Flow measures and moves nodes through its own changes; keep them in
  // local state and take a fresh copy (with the measured sizes kept) whenever
  // the stored structure changes.
  const [nodes, setNodes] = useState<BoxNode[]>(derived);
  const [from, setFrom] = useState(derived);
  if (from !== derived) {
    setFrom(derived);
    setNodes((prev) => derived.map((n) => {
      const old = prev.find((p) => p.id === n.id);
      return old?.measured ? { ...n, measured: old.measured } : n;
    }));
  }
  const onNodesChange = useCallback((changes: NodeChangeset<BoxNode>) => {
    // Boxes are removed from the panel or the list, never by a key on the board.
    for (const r of changes.getByType('remove')) changes.remove(r);
    setNodes((ns) => changes.applyTo(ns));
  }, []);

  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const edges = useMemo((): Edge[] => state.links.map((l) => {
    const id = `${l.owner}>${l.company}`;
    const pct = Math.round(l.pct * 10) / 10;
    const over = ownedPct(state, l.company) > 100 + 1e-9;
    return {
      id, source: l.owner, target: l.company, selected: id === selectedEdge,
      label: `${pct} %`,
      ariaLabel: c.edgeLabel.replace('{owner}', nameOf(l.owner)).replace('{pct}', String(pct)).replace('{company}', nameOf(l.company)),
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      className: over ? 'company-edge-over' : undefined,
    };
  }), [state, selectedEdge, nameOf, c]);

  const isValidConnection: IsValidConnection = useCallback(
    // A fully owned company takes no new line: lower a share in the panel first.
    (conn) => !!conn.source && !!conn.target && freePct(state, conn.target) > 0 && possibleOwners(state, conn.target).includes(conn.source),
    [state],
  );
  const onConnect = useCallback((conn: Connection) => {
    setState((s) => (freePct(s, conn.target) > 0 && possibleOwners(s, conn.target).includes(conn.source)
      ? setOwnership(s, conn.source, conn.target, freePct(s, conn.target))
      : s));
    onSelect(conn.target);
  }, [setState, onSelect]);

  return (
    <div className="company-board h-[520px] rounded-[var(--radius-md)] border" style={{ borderColor: 'var(--border)' }}>
      <ReactFlow<BoxNode, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        // Every dragged box (one, or all the selected ones) keeps its new place.
        onNodeDragStop={(_, _node, dragged) => setState((s) => placeBoxes(s, Object.fromEntries(
          dragged.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }]),
        )))}
        onNodeClick={(_, node) => { setSelectedEdge(null); if (node.data.kind === 'company') onSelect(node.id); }}
        onEdgeClick={(_, edge) => setSelectedEdge(edge.id)}
        // Keyboard selection (focus a line, Enter) arrives as a change, not a click.
        onEdgesChange={(changes) => {
          for (const ch of changes.getByType('select')) setSelectedEdge(ch.selected ? ch.id : null);
        }}
        onPaneClick={() => setSelectedEdge(null)}
        onEdgesDelete={(gone) => {
          setSelectedEdge(null);
          setState((s) => gone.reduce((acc, e) => removeOwnership(acc, e.source, e.target), s));
        }}
        isValidConnection={isValidConnection}
        onConnect={onConnect}
        deleteKeyCode={['Backspace', 'Delete']}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        minZoom={0.3}
        maxZoom={1.5}
        aria-label={c.boardLabel}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
