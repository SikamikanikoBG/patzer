// Lab: set up the board from a screenshot or a diagram. The picture is read in
// the browser and never leaves it. A picture can't say whose move it is, and
// the reader can be wrong, so the cut-out board stays next to the controls.

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageUp, Loader2, X } from 'lucide-react';
import type { ScannedBoard } from '../lib/boardRecognizer';
import {
  canBeToMove, guessBottom, guessToMove, isPossible, scanToFen, unsureSquares, type Side,
} from '../lib/boardScan';
import { cn } from '../lib/utils';

type State =
  | { step: 'idle' | 'reading' }
  | { step: 'error'; error: 'badFile' | 'notFound' | 'failed' }
  | { step: 'done'; scan: ScannedBoard; bottom: Side; toMove: Side; possible: boolean };

export default function BoardFromImage({ onPosition }: {
  /** `possible`: a position to put on the board. If not, a FEN to correct. */
  onPosition: (fen: string, bottom: Side, possible: boolean) => void;
}) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ step: 'idle' });
  const [dragging, setDragging] = useState(false);
  // A second picture, or leaving the page, drops the read still running.
  const latest = useRef(0);

  function show(scan: ScannedBoard, bottom: Side, toMove: Side) {
    const fen = scanToFen(scan, bottom, toMove);
    const possible = isPossible(fen);
    setState({ step: 'done', scan, bottom, toMove, possible });
    onPosition(fen, bottom, possible);
  }

  async function read(file: File | undefined) {
    if (!file) return;
    const id = ++latest.current;
    const fail = (error: 'badFile' | 'notFound' | 'failed') => {
      if (id === latest.current) setState({ step: 'error', error });
    };
    setState({ step: 'reading' });
    let picture: ImageBitmap;
    try {
      picture = await createImageBitmap(file);
    } catch {
      return fail('badFile');
    }
    try {
      const { scanBoard } = await import('../lib/boardRecognizer');
      const scan = await scanBoard(picture);
      if (!scan) return fail('notFound');
      if (id !== latest.current) return;
      const bottom = guessBottom(scan);
      show(scan, bottom, guessToMove(scan, bottom));
    } catch (e) {
      console.error('[lab] board reader', e);
      fail('failed');
    } finally {
      picture.close();
    }
  }

  // Ctrl+V anywhere in the Lab. Pasting text (a FEN) is left alone.
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      void readRef.current(file);
    };
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('paste', onPaste);
      latest.current++;
    };
  }, []);

  const reading = state.step === 'reading';
  const unsure = state.step === 'done' ? unsureSquares(state.scan, state.bottom) : [];

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); void read(e.dataTransfer.files[0]); }}
      className={cn('card space-y-3 p-4', dragging && 'ring-2 ring-board-dark')}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('lab.image.title')}</h2>
        <div className="flex items-center gap-1">
          <button onClick={() => fileRef.current?.click()} disabled={reading} className="btn-secondary whitespace-nowrap text-sm">
            {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageUp className="h-4 w-4" />}
            {t(reading ? 'lab.image.reading' : 'lab.image.choose')}
          </button>
          {(state.step === 'done' || state.step === 'error') && (
            <button onClick={() => setState({ step: 'idle' })} className="btn-ghost p-1" aria-label={t('lab.image.close')}>
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          aria-label={t('lab.image.choose')}
          // Cleared, so choosing the same file again reads it again.
          onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }}
        />
      </div>

      {state.step === 'error' ? (
        <p role="alert" className="text-xs text-mistake">{t(`lab.image.${state.error}`)}</p>
      ) : state.step === 'done' ? (
        <div className="flex flex-wrap items-start gap-3">
          <img src={state.scan.preview} alt={t('lab.image.alt')} className="h-32 w-32 rounded" />
          <div className="min-w-[10rem] flex-1 space-y-2 text-xs">
            <SideChoice
              label={t('lab.image.toMove')}
              value={state.toMove}
              disabled={(side) => !canBeToMove(state.scan, state.bottom, side)}
              onChange={(side) => show(state.scan, state.bottom, side)}
            />
            <SideChoice
              label={t('lab.image.bottom')}
              value={state.bottom}
              onChange={(side) => show(state.scan, side, guessToMove(state.scan, side))}
            />
            {!state.possible ? (
              <p role="alert" className="text-mistake">{t('lab.image.impossible')}</p>
            ) : unsure.length > 0 ? (
              <p role="alert" className="text-mistake">
                {t('lab.image.unsure')} <span dir="ltr" className="font-mono">{unsure.join(', ')}</span>
              </p>
            ) : !state.scan.reliable ? (
              <p role="alert" className="text-mistake">{t('lab.image.unsureAll')}</p>
            ) : (
              <p className="text-chesscom-500">{t('lab.image.check')}</p>
            )}
          </div>
        </div>
      ) : (
        <p className="text-xs text-chesscom-500">{t('lab.image.hint')}</p>
      )}
    </div>
  );
}

function SideChoice({ label, value, disabled, onChange }: {
  label: string; value: Side; disabled?: (side: Side) => boolean; onChange: (side: Side) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={label} className="flex items-center justify-between gap-2">
      <span className="text-chesscom-500">{label}</span>
      <span className="flex gap-1">
        {(['white', 'black'] as const).map((side) => (
          <button
            key={side}
            onClick={() => onChange(side)}
            disabled={disabled?.(side)}
            aria-pressed={value === side}
            className={cn(
              'rounded px-2 py-1 font-semibold disabled:opacity-40',
              value === side
                ? 'bg-board-dark text-white'
                : 'bg-chesscom-100 text-chesscom-700 dark:bg-chesscom-700 dark:text-chesscom-200',
            )}
          >
            {t(`lab.image.${side}`)}
          </button>
        ))}
      </span>
    </div>
  );
}
