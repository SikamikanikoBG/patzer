// How big a board may be so that all of it is on the screen: the height of the
// window from where the board starts down to the footer. Put the ref on the
// element the board starts at the top of; it gets the size as `--board-max`.

import { useLayoutEffect, useRef } from 'react';

/** Footer and page padding on a computer. */
const BELOW_PX = 68;
/** Header (or footer) and margins, for a board further down a long page. */
const AROUND_PX = 88;

/** `top`: where the board starts on the page. Under a long intro there is no
 *  useful room left, so there it fits the window once you scroll to it. */
export function boardMax(top: number, viewport: number): number {
  const room = viewport - top - BELOW_PX;
  return Math.round(Math.max(room >= viewport * 0.6 ? room : viewport - AROUND_PX, 240));
}

export function useBoardFit<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.setProperty('--board-max', `${boardMax(top, window.innerHeight)}px`);
    };
    fit();
    window.addEventListener('resize', fit);
    // What is above the board can change its height too (a banner, wrapped tabs).
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    observer?.observe(document.body);
    return () => { window.removeEventListener('resize', fit); observer?.disconnect(); };
  }, []);
  return ref;
}
