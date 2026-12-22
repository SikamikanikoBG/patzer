import { useSyncExternalStore } from 'react';

/** True while the CSS media query matches; follows resizes and rotation. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/** Phones and tablets: below Tailwind's `lg` breakpoint. */
export const PHONE_QUERY = '(max-width: 1023px)';

/** Game Review splits into three columns (moves | board | coach) from this
 *  width up. Below it, a third column makes the board smaller than two columns
 *  do (534 px vs 810 px at 1440 x 900), so laptops keep two. See #154. */
export const REVIEW_THREE_COLUMN_MIN_PX = 1800;
export const REVIEW_THREE_COLUMN_QUERY = `(min-width: ${REVIEW_THREE_COLUMN_MIN_PX}px)`;
