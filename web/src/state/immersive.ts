// "Immersive" screens — a game being played or reviewed on a phone — bring
// their own bottom bar, so the app's bottom tab bar and footer step aside
// while one is on screen. Pages switch it on with useImmersive(true); with
// `fill` the page also gets exactly the height left under the top bar (no
// page scrolling) and lays itself out inside it.

import { useEffect, useSyncExternalStore } from 'react';

let count = 0;
let fills = 0;
let focused = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function useImmersive(on: boolean, fill = false): void {
  useEffect(() => {
    if (!on) return;
    count++;
    if (fill) fills++;
    emit();
    return () => { count--; if (fill) fills--; emit(); };
  }, [on, fill]);
}

/** A game on a computer: the sidebar steps aside for the board, as in
 *  chess.com's focus mode. */
export function useFocusMode(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    focused++;
    emit();
    return () => { focused--; emit(); };
  }, [on]);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useIsImmersive(): boolean {
  return useSyncExternalStore(subscribe, () => count > 0, () => false);
}

export function useIsFill(): boolean {
  return useSyncExternalStore(subscribe, () => fills > 0, () => false);
}

export function useIsFocused(): boolean {
  return useSyncExternalStore(subscribe, () => focused > 0, () => false);
}
