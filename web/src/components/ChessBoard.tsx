import { createElement, useEffect, useRef, useState } from 'react';
import { Chessground } from 'chessground';
import type { Api as CgApi } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { Key, Color } from 'chessground/types';
import { Chess } from 'chess.js';
import { bendKnightArrows } from '../lib/knightArrows';
import { useGameplay } from '../lib/gameplay';
import { ARROW_BRUSHES } from '../themes/arrows';

interface Props {
  fen: string;
  orientation?: 'white' | 'black';
  movable?: boolean;
  turnColor?: Color;
  onMove?: (uci: string) => void;
  lastMove?: [Key, Key];
  arrows?: { orig: Key; dest: Key; brush?: string }[];
  size?: number;
  /** Bump to force the board to re-sync to the current `fen` prop (e.g. after
   *  a rolled-back blunder warning, or after the server rejects a move). */
  resetKey?: number;
  /** Games: a pawn becomes a queen without asking, unless Alt is held. */
  autoQueen?: boolean;
}

/** How long a piece takes to its new square. */
const MOVE_MS = 240;
const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export type PieceLetter = 'q' | 'r' | 'b' | 'n';

export default function ChessBoard({
  fen, orientation = 'white', movable = false, turnColor, onMove,
  lastMove, arrows, size, resetKey, autoQueen = false,
}: Props) {
  const { legal_moves: showDests } = useGameplay();
  const ref = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<CgApi | null>(null);
  const [promotion, setPromotion] = useState<{ from: string; to: string; color: 'white' | 'black' } | null>(null);
  const [cancelled, setCancelled] = useState(0);

  // chessground's events.after closure is fixed at mount, so without these
  // refs `needsPromotion` would see the start FEN every move — a pawn pushing
  // to the 8th rank then looks like a non-promotion move, gets sent as a bare
  // 4-char UCI, and the server rejects it as illegal.
  const fenRef = useRef(fen);
  const onMoveRef = useRef(onMove);
  const turnColorRef = useRef(turnColor);
  const autoQueenRef = useRef(autoQueen);
  autoQueenRef.current = autoQueen;
  const altHeld = useRef(false);
  useEffect(() => {
    const track = (e: KeyboardEvent | MouseEvent) => { altHeld.current = e.altKey; };
    const events = ['keydown', 'keyup', 'mousedown', 'mouseup'] as const;
    for (const e of events) window.addEventListener(e, track, true);
    return () => { for (const e of events) window.removeEventListener(e, track, true); };
  }, []);
  fenRef.current = fen;
  onMoveRef.current = onMove;
  turnColorRef.current = turnColor;

  // chessground caches the board's position on screen and only refreshes it on
  // window resize/scroll. Anything that moves the board *without* a resize
  // leaves that cache stale, and from then on every click is mapped to the
  // wrong square — the piece under the cursor never gets selected and the
  // board looks dead. Playing Black in a PvP game hit this every single time:
  // the board mounts while the opponent is still connecting (the "waiting for
  // them to come back" banner is on screen), the banner disappears the moment
  // they arrive, the board slides up by its height, and Black can't move a
  // piece for the rest of the game. A refresh "fixed" it, which is why it
  // looked like a flaky socket.
  const rectRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  function measure() {
    const r = ref.current!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  function syncBounds() {
    if (!ref.current || !apiRef.current) return;
    const now = measure();
    const prev = rectRef.current;
    if (prev
      && Math.abs(prev.x - now.x) < 0.5 && Math.abs(prev.y - now.y) < 0.5
      && Math.abs(prev.w - now.w) < 0.5 && Math.abs(prev.h - now.h) < 0.5) return;
    rectRef.current = now;
    if (prev) apiRef.current.redrawAll();
  }

  function handleAfter(orig: Key, dest: Key) {
    if (needsPromotion(fenRef.current, orig, dest)) {
      if (autoQueenRef.current && !altHeld.current) { onMoveRef.current?.(orig + dest + 'q'); return; }
      // Show our picker instead of auto-promoting
      setPromotion({ from: orig, to: dest, color: turnColorRef.current ?? 'white' });
      // Don't call onMove yet — wait for piece pick
      return;
    }
    onMoveRef.current?.(orig + dest);
  }

  // Mount chessground once
  useEffect(() => {
    if (!ref.current) return;
    const config: Config = {
      fen,
      orientation,
      turnColor,
      coordinates: true,
      // Pieces glide to their square, so the eye can follow which one went
      // where. Short enough for bullet: our own move is on the board before the
      // server confirms it, and a piece you drag lands without a glide.
      animation: { enabled: !prefersReducedMotion(), duration: MOVE_MS },
      highlight: { lastMove: true, check: true },
      movable: {
        ...(movable
          ? { color: turnColor, free: false, dests: legalDests(fen), showDests }
          : { free: false }),
        // Must be installed regardless of `movable` at mount time — chessground
        // deep-merges `set()` calls, so if the board first mounts while it
        // isn't the player's turn (e.g. playing Black), `events` would
        // otherwise stay `{}` for the life of the board and every drop would
        // be silently swallowed (#3). Harmless when it isn't your turn:
        // chessground only fires `after` for moves it already permitted via
        // `movable.dests`/`movable.color`.
        events: { after: handleAfter },
      },
      // Premoves: chessground queues a move while it's the opponent's turn and
      // auto-plays it (firing `movable.events.after`) when the opponent's move
      // arrives via the next `set()`. Free win for blitz/bullet — the CSS
      // for premove-dest squares was already in place but the config wasn't.
      premovable: { enabled: true, showDests, castle: true },
      // Nearer pieces in front: a 3D set reaches over the square behind.
      addPieceZIndex: true,
      drawable: { enabled: true, defaultSnapToValidMove: true, brushes: ARROW_BRUSHES },
      // A press only selects. With autoDistance, chessground treats it as a drag that
      // has already started and snaps the piece's centre to the pointer: it jumps.
      draggable: { autoDistance: false },
    };
    apiRef.current = Chessground(ref.current, config);
    const stopBending = bendKnightArrows(ref.current, apiRef.current);
    rectRef.current = measure();
    // Size changes (a collapsing sidebar, a phone rotating) don't reach
    // chessground on their own either — `syncBounds` is cheap, so just call it.
    const ro = new ResizeObserver(() => syncBounds());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      stopBending();
      apiRef.current?.destroy();
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Compare by value: the page builds a fresh `lastMove`/`arrows` array every
  // render, and during a timed game it renders ten times a second for the
  // clock. Keyed on identity, every tick re-`set()` the board to the last
  // position the server confirmed — a piece you had just dropped jumped back
  // to its square until the server answered, a drag in progress was reset,
  // and drawn arrows vanished. On bullet that read as input lag.
  const lastMoveKey = lastMove ? lastMove.join('') : '';
  const arrowsKey = arrows ? arrows.map((a) => `${a.orig}${a.dest}${a.brush ?? ''}`).join(',') : '';

  // Sync on prop changes (also when resetKey bumps — used to roll back illegal/cancelled moves)
  useEffect(() => {
    if (!apiRef.current) return;
    apiRef.current.set({
      fen,
      orientation,
      turnColor,
      lastMove,
      movable: {
        ...(movable
          ? { color: turnColor, free: false, dests: legalDests(fen), showDests }
          : { free: false }),
        events: { after: handleAfter },
      },
    });
    if (arrows && arrows.length) {
      apiRef.current.setShapes(arrows.map((a) => ({ orig: a.orig, dest: a.dest, brush: a.brush ?? 'green' })));
    } else {
      apiRef.current.setShapes([]);
    }
    syncBounds();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, orientation, turnColor, lastMoveKey, movable, arrowsKey, resetKey, showDests, cancelled]);

  function pickPromotion(piece: PieceLetter) {
    if (!promotion) return;
    onMove?.(promotion.from + promotion.to + piece);
    setPromotion(null);
  }
  function cancelPromotion() {
    if (!promotion) return;
    setPromotion(null);
    // Chessground has already played the pawn: besides moving it, it passed the
    // turn and dropped the legal moves. Restore all of it, not only the pieces,
    // or the board takes no more moves until the position changes.
    setCancelled((n) => n + 1);
  }

  const style: React.CSSProperties = size != null
    ? { width: size, height: size }
    : { width: '100%', aspectRatio: '1 / 1' };

  return (
    <div className="relative" dir="ltr">
      {/* `isolate`: the pieces' z-index stays inside, below badges and menus. */}
      <div ref={ref} className="isolate" style={style} />
      {promotion && (
        <PromotionPicker
          color={promotion.color}
          square={promotion.to}
          orientation={orientation}
          onPick={pickPromotion}
          onCancel={cancelPromotion}
        />
      )}
    </div>
  );
}

export function PromotionPicker({ color, square, orientation, onPick, onCancel }:
  { color: 'white' | 'black'; square: string; orientation: 'white' | 'black'; onPick: (p: PieceLetter) => void; onCancel: () => void }) {
  const file = square.charCodeAt(0) - 97;
  const rank = parseInt(square[1]!, 10) - 1;
  const flip = orientation === 'black';
  const left = `${(flip ? 7 - file : file) * 12.5}%`;
  // A column over the promotion square, as on chess.com: the queen lies on the
  // square itself, so clicking there again picks her.
  const atTop = (rank === 7) !== flip;
  const pieces: PieceLetter[] = ['q', 'r', 'b', 'n'];
  const roles: Record<PieceLetter, string> = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };

  return (
    <>
      <div className="absolute inset-0 z-30 cursor-pointer" onClick={onCancel} />
      <div
        className={`absolute z-40 flex w-[12.5%] overflow-hidden rounded bg-white shadow-lift ${atTop ? 'top-0 flex-col' : 'bottom-0 flex-col-reverse'}`}
        style={{ left }}
      >
        {pieces.map((p) => (
          <button key={p} type="button" onClick={(e) => { e.stopPropagation(); onPick(p); }}
            className="relative block aspect-square w-full transition-colors hover:bg-black/10"
            title={p.toUpperCase()}>
            {/* Chessground's own markup, so it is the piece set of the board. */}
            <span className="cg-wrap block h-full w-full">
              {createElement('piece', { class: `${color} ${roles[p]}`, style: { position: 'absolute', inset: 0, width: '100%', height: '100%' } })}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function legalDests(fen: string): Map<Key, Key[]> {
  const chess = new Chess(fen);
  const map = new Map<Key, Key[]>();
  for (const m of chess.moves({ verbose: true })) {
    const arr = map.get(m.from as Key) ?? [];
    arr.push(m.to as Key);
    map.set(m.from as Key, arr);
  }
  return map;
}

function needsPromotion(fen: string, from: string, to: string): boolean {
  const chess = new Chess(fen);
  const piece = chess.get(from as never);
  if (!piece || piece.type !== 'p') return false;
  return (piece.color === 'w' && to[1] === '8') || (piece.color === 'b' && to[1] === '1');
}
