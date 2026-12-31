// @vitest-environment happy-dom
// Parents pass a new onClose on each render. That must not move the focus: a
// dialog under another one would take it back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, StrictMode, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { useFocusTrap } from './useFocusTrap';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Dialog({ onClose }: { onClose: () => void }) {
  const ref = useFocusTrap<HTMLDivElement>(onClose);
  return <div ref={ref}><button>One</button></div>;
}

it('a render with a new onClose keeps the focus, and Escape calls the new one', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const other = document.body.appendChild(document.createElement('button'));
  const root = createRoot(host);
  const [before, after] = [vi.fn(), vi.fn()];
  act(() => root.render(<Dialog onClose={before} />));
  other.focus();
  act(() => root.render(<Dialog onClose={after} />));
  expect(document.activeElement).toBe(other);
  host.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(before).not.toHaveBeenCalled();
  expect(after).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});

describe('the focus when a dialog opens', () => {
  function Form({ autoFocus, initial }: { autoFocus?: boolean; initial?: boolean }) {
    const second = useRef<HTMLInputElement>(null);
    const ref = useFocusTrap<HTMLDivElement>(() => {}, initial ? second : undefined);
    return (
      <div ref={ref}>
        <button id="x">X</button>
        <input id="name" defaultValue="Rent" autoFocus={autoFocus} />
        <input id="second" defaultValue="100" ref={second} />
      </div>
    );
  }
  it.each([
    ['the field with autoFocus, with its text not selected', { autoFocus: true }, 'name', ''],
    ['the first control without one', {}, 'x', ''],
    ['the control the dialog names, before autoFocus, with its text selected', { autoFocus: true, initial: true }, 'second', '100'],
  ])('is on %s', (_name, props, id, selected) => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(<Form {...props} />));
    const at = document.activeElement as HTMLInputElement;
    expect(at.id).toBe(id);
    if (at.tagName === 'INPUT') expect(at.value.slice(at.selectionStart!, at.selectionEnd!)).toBe(selected);
    act(() => root.unmount());
    host.remove();
  });
});

describe('the focus after a dialog closes', () => {
  let root: Root;
  let host: HTMLElement;
  const render = (node: ReactNode) => act(() => root.render(node));
  const get = (id: string) => document.getElementById(id)!;

  beforeEach(() => {
    host = document.body.appendChild(document.createElement('main'));
    host.tabIndex = -1;
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function Auto() {
    const ref = useFocusTrap<HTMLDivElement>(() => {});
    return createPortal(<div ref={ref}><button>X</button><input id="auto" autoFocus /></div>, document.body);
  }
  const Rows = ({ ids, children }: { ids: string[]; children?: ReactNode }) => (
    <>
      <button id="add">Add</button>
      <ul>{ids.map(id => <li key={id}><button id={id}>{id}</button><button id={`del-${id}`}>x</button></li>)}</ul>
      {children}
    </>
  );

  it('goes back to the opener when a field in the dialog has autoFocus', () => {
    render(<Rows ids={['a']} />);
    get('a').focus();
    render(<Rows ids={['a']}><Auto /></Rows>);
    expect(document.activeElement).not.toBe(get('a'));
    render(<Rows ids={['a']} />);
    expect(document.activeElement).toBe(get('a'));
  });

  it('goes back to the dialog under it, then to the opener of that one', () => {
    function Outer({ inner }: { inner: boolean }) {
      const ref = useFocusTrap<HTMLDivElement>(() => {});
      return <div ref={ref}><button>X</button><button id="ask">Ask</button>{inner && <Auto />}</div>;
    }
    render(<Rows ids={['a']} />);
    get('a').focus();
    render(<Rows ids={['a']}><Outer inner={false} /></Rows>);
    get('ask').focus();
    render(<Rows ids={['a']}><Outer inner /></Rows>);
    render(<Rows ids={['a']}><Outer inner={false} /></Rows>);
    expect(document.activeElement).toBe(get('ask'));
    // Both closed at once.
    render(<Rows ids={['a']}><Outer inner /></Rows>);
    render(<Rows ids={['a']} />);
    expect(document.activeElement).toBe(get('a'));
  });

  it.each([
    ['the next row', ['a', 'b', 'c'], 'b', 'c'],
    ['the row before, for the last one', ['a', 'b'], 'b', 'a'],
    ['the control nearest the list, for the only one', ['a'], 'a', 'add'],
  ])('goes to %s when the row it was opened from is deleted', (_name, ids, gone, focused) => {
    render(<Rows ids={ids} />);
    get(`del-${gone}`).focus();
    render(<Rows ids={ids}><Dialog onClose={() => {}} /></Rows>);
    render(<Rows ids={ids.filter(id => id !== gone)} />);
    expect(document.activeElement).toBe(get(focused));
  });

  it('goes to the page when nothing around the opener is left', () => {
    render(<div key="old"><button id="a">a</button></div>);
    get('a').focus();
    render(<div key="old"><button id="a">a</button><Auto /></div>);
    render(<p>Other page</p>);
    expect(document.activeElement).toBe(host);
  });

  // From the document, the next Tab would start where the dialog was and leave the page.
  it('goes to the page when nothing had the focus', () => {
    render(<Rows ids={['a']}><Auto /></Rows>);
    render(<Rows ids={['a']} />);
    expect(document.activeElement).toBe(host);
  });

  // Safari does not focus a button on a click, so a confirm opened there from a
  // dialog has no opener.
  it('goes to the dialog under it when nothing had the focus', () => {
    const outer = (inner: boolean) => (
      <Rows ids={['a']}>
        <div role="dialog" aria-modal="true"><button id="close">X</button></div>
        {inner && <Auto />}
      </Rows>
    );
    render(outer(false));
    render(outer(true));
    render(outer(false));
    expect(document.activeElement).toBe(get('close'));
  });

  it('does not climb out of a closed dialog to the skip link', () => {
    const app = document.body.appendChild(document.createElement('div'));
    app.innerHTML = '<a href="#main">Skip</a>';
    app.append(host);
    const Layer = () => createPortal(<div><button id="inner">Inner</button></div>, document.body);
    render(<Layer />);
    get('inner').focus();
    render(<><Layer /><Auto /></>);
    render(null);
    expect(document.activeElement).toBe(host);
    app.remove();
  });

  it('stays on the autoFocus field of a dialog that replaces another, and in StrictMode', () => {
    const page = (dialog: ReactNode) => <StrictMode><Rows ids={['a']}>{dialog}</Rows></StrictMode>;
    for (const wrap of [(d: ReactNode) => <Rows ids={['a']}>{d}</Rows>, page]) {
      render(wrap(null));
      get('a').focus();
      render(wrap(<Auto key="direct" />));
      expect(document.activeElement).toBe(get('auto'));
      render(wrap(null));
      expect(document.activeElement).toBe(get('a'));
      render(wrap(<Dialog key="first" onClose={() => {}} />));
      render(wrap(<Auto key="second" />));
      expect(document.activeElement).toBe(get('auto'));
      render(wrap(null));
      expect(document.activeElement).toBe(get('a'));
    }
  });

  it('goes back to the opener of a dialog that is switched on, not mounted', () => {
    function Sheet({ open }: { open: boolean }) {
      const ref = useFocusTrap<HTMLDivElement>(() => {}, undefined, open);
      return open ? <div ref={ref}><button>X</button><input autoFocus /></div> : null;
    }
    render(<Rows ids={['a', 'b']}><Sheet open={false} /></Rows>);
    for (const id of ['a', 'b']) {
      get(id).focus();
      render(<Rows ids={['a', 'b']}><Sheet open /></Rows>);
      render(<Rows ids={['a', 'b']}><Sheet open={false} /></Rows>);
      expect(document.activeElement).toBe(get(id));
    }
  });
});
