import { useEffect, useRef, type RefObject } from 'react';

const read = (key: string): number | null => {
  try { const v = window.sessionStorage.getItem(key); return v === null ? null : Number(v); } catch { return null; }
};
const write = (key: string, value: number) => {
  try { window.sessionStorage.setItem(key, String(Math.round(value))); } catch { /* private mode: scroll simply is not remembered */ }
};

/** The nearest ancestor that scrolls (the app shell scrolls its content area, not the window). */
export function findScrollParent(el: HTMLElement | null): HTMLElement | Window {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return window;
}

/**
 * Remembers the scroll position of a list per `key` (for example the URL query) and restores it when the same key comes
 * back (back button, returning from a ticket); a key seen for the first time starts at the top.
 * `ready` turns true once the rows for `key` are on screen.
 */
export function useScrollRestore(anchor: RefObject<HTMLElement>, key: string, ready: boolean) {
  const restoredFor = useRef<string | null>(null);

  useEffect(() => {
    if (!ready) return undefined;
    const scroller = findScrollParent(anchor.current);
    const top = () => (scroller instanceof Window ? window.scrollY : scroller.scrollTop);
    const to = (y: number) => (scroller instanceof Window ? window.scrollTo(0, y) : scroller.scrollTo({ top: y }));
    if (restoredFor.current !== key) {
      restoredFor.current = key;
      const saved = read(key);
      requestAnimationFrame(() => to(saved ?? 0));
    }
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => write(key, top()));
    };
    const target: HTMLElement | Window = scroller;
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => { cancelAnimationFrame(frame); target.removeEventListener('scroll', onScroll); };
  }, [anchor, key, ready]);
}
