import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { AlertTriangle, Bookmark, Clock, Upload } from 'lucide-react';

// Shared parts of the bookmark importers' windows (Nordnet holdings,
// Skatteetaten). What each importer reads and reviews stays in its own modal.

/** "Steg 1 av 3 · Hent tallene": the line under the window title. */
export function ImportStepLabel({ children }: { children: ReactNode }) {
  return <p className="text-[12px]" style={{ color: 'var(--text-2)' }}>{children}</p>;
}

/**
 * The bookmark to drag to the bookmarks bar. React refuses `javascript:` URLs
 * in JSX, so the href is set on the DOM node; dragging copies it. A click
 * inside Headroom runs nothing and calls `onClickHint`.
 */
export function BookmarkletLink({ href, label, hint, onClickHint }: {
  href: string;
  label: string;
  hint: string;
  onClickHint: () => void;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    ref.current?.setAttribute('href', href);
  }, [href]);
  return (
    // eslint-disable-next-line jsx-a11y/anchor-is-valid -- href is set on the node (React blocks javascript: URLs)
    <a
      ref={ref}
      href="#"
      draggable
      onClick={(e) => { e.preventDefault(); onClickHint(); }}
      title={hint}
      className="inline-flex items-center gap-2 h-8 px-4 rounded-full text-[12px] font-semibold cursor-grab select-none"
      style={{ background: 'var(--brass)', color: 'var(--bg-page)', boxShadow: '0 0 0 4px color-mix(in srgb, var(--brass) 20%, transparent)' }}
    >
      <Bookmark size={13} /> {label}
    </a>
  );
}

const capStyle = { color: 'var(--text-3)' };

/** "Første gang: dra knappen … / Hver gang: 1. 2. 3." with the privacy and fallback lines. */
export function BookmarkletInstructions({ firstTime, dragHint, link, everyTime, steps, privacy, fallback }: {
  firstTime: string;
  dragHint: string;
  link: ReactNode;
  everyTime: string;
  steps: string[];
  privacy: string;
  fallback?: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={capStyle}>{firstTime}</div>
        <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>{dragHint}</p>
        {link}
      </div>
      <div className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={capStyle}>{everyTime}</div>
        <ol className="list-decimal pl-5 space-y-1.5 text-[13px]" style={{ color: 'var(--text-2)' }}>
          {steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
      </div>
      <p className="text-[11px] leading-relaxed" style={capStyle}>{privacy}</p>
      {fallback && <p className="text-[11px]" style={{ color: 'var(--text-2)' }}>{fallback}</p>}
    </div>
  );
}

/** A dashed drop zone that also opens the file picker. Files are read in the browser. */
export function FileDropZone({ accept, multiple, title, sub, onFiles }: {
  accept: string;
  multiple?: boolean;
  title: string;
  sub?: string;
  onFiles: (files: File[]) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    onFiles([...e.dataTransfer.files]);
  };
  return (
    <>
      <input ref={fileRef} type="file" accept={accept} multiple={multiple} className="hidden" onChange={(e) => { if (e.target.files) onFiles([...e.target.files]); e.target.value = ''; }} />
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className="w-full flex flex-col items-center gap-1 py-6 rounded-[8px] border border-dashed transition-colors"
        style={{ borderColor: dragOver ? 'var(--accent)' : 'var(--brass-dim)', background: dragOver ? 'var(--accent-bg)' : 'transparent' }}
      >
        <Upload size={16} className="text-[var(--text-2)]" />
        <span className="text-[13px] font-semibold text-[var(--text-1)]">{title}</span>
        {sub && <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{sub}</span>}
      </button>
    </>
  );
}

/** "Venter på dataene": the import window a bookmark opened from another site, before its data comes. */
export function BookmarkWaitingNotice({ text }: { text: string }) {
  return (
    <div role="status" className="flex items-start gap-2 border bg-[var(--accent-bg)] border-[color-mix(in_srgb,var(--accent)_30%,transparent)] rounded-[6px] px-3 py-2.5 text-[12px] text-[var(--accent)]">
      <Clock size={14} className="shrink-0 mt-px" aria-hidden />
      <p className="flex-1 font-medium">{text}</p>
    </div>
  );
}

/** "Bokmerket er utdatert. Lag nytt" in the review of an import from an old bookmark. */
export function OutdatedBookmarkNotice({ text, action, onRenew }: { text: string; action: string; onRenew: () => void }) {
  return (
    <div className="flex items-center gap-2 border bg-[var(--warning-bg)] border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-[6px] px-3 py-2.5 text-[12px] text-[var(--warning)]">
      <AlertTriangle size={14} className="shrink-0" aria-hidden />
      <p className="flex-1 font-medium">{text}</p>
      <button type="button" onClick={onRenew} className="underline underline-offset-2 font-semibold">
        {action}
      </button>
    </div>
  );
}
