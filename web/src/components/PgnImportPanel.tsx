import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, FileUp, Upload, X } from 'lucide-react';
import { api } from '../api';
import { cn } from '../lib/utils';

const MAX_BYTES = 10_000_000;

interface PgnImportResult {
  imported: number;
  total: number;
  duplicates: number;
  skipped: Record<string, number>;
  ids: number[];
}


export default function PgnImportControl({ onDone }: {
  onDone: (message: { text: string; error?: boolean }) => void;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <button onClick={() => setOpen((value) => !value)} className="btn-secondary text-sm">
          <FileText className="h-4 w-4" /> {t('review.pgn.open')}
        </button>
      </div>
      {open && <PgnImportPanel onClose={() => setOpen(false)} onDone={onDone} />}
    </div>
  );
}

function PgnImportPanel({ onClose, onDone }: {
  onClose: () => void;
  onDone: (message: { text: string; error?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (pgn: string) => api.postText<PgnImportResult>('/api/games/import/pgn', pgn),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['games'] });
      if (result.ids.length === 1) {
        navigate(`/review/${result.ids[0]}`);
        return;
      }
      const skipped = Object.values(result.skipped).reduce((sum, count) => sum + count, 0);
      onDone({ text: t('review.pgn.importedMany', { n: result.imported, dup: result.duplicates, skipped }) });
      onClose();
    },
    onError: (cause) => {
      const code = (cause as Error).message;
      setError(t(`review.pgn.error.${code}`, { defaultValue: t('review.pgn.error.generic') }));
    },
  });

  async function chooseFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError(t('review.pgn.error.too_large'));
      return;
    }
    const contents = await file.text();
    if (new Blob([contents]).size > MAX_BYTES) {
      setError(t('review.pgn.error.too_large'));
      return;
    }
    setText(contents);
    setFileName(file.name);
  }

  function submit() {
    setError(null);
    if (!text.trim()) {
      setError(t('review.pgn.error.empty'));
      return;
    }
    if (new Blob([text]).size > MAX_BYTES) {
      setError(t('review.pgn.error.too_large'));
      return;
    }
    mutation.mutate(text);
  }

  return (
    <div className="card space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{t('review.pgn.title')}</h2>
          <p className="text-xs text-chesscom-500">{t('review.pgn.hint')}</p>
        </div>
        <button onClick={onClose} className="btn-ghost p-1" aria-label={t('review.pgn.close')}>
          <X className="h-4 w-4" />
        </button>
      </div>

      <textarea
        value={text}
        onChange={(event) => { setText(event.target.value); setFileName(null); setError(null); }}
        placeholder={t('review.pgn.placeholder')}
        spellCheck={false}
        rows={8}
        className="input w-full resize-y font-mono text-xs"
      />

      <div
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); void chooseFile(event.dataTransfer.files[0]); }}
        className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-chesscom-300 px-3 py-2 text-sm dark:border-chesscom-600"
      >
        <input
          ref={fileRef}
          type="file"
          accept=".pgn,application/x-chess-pgn,text/plain"
          className="hidden"
          onChange={(event) => { void chooseFile(event.target.files?.[0]); event.target.value = ''; }}
        />
        <button type="button" onClick={() => fileRef.current?.click()} className="btn-secondary text-sm">
          <FileUp className="h-4 w-4" /> {t('review.pgn.upload')}
        </button>
        <span className="truncate text-xs text-chesscom-500">{fileName ?? t('review.pgn.drop')}</span>
      </div>

      {error && <div className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}

      <div className="flex justify-end">
        <button onClick={submit} disabled={mutation.isPending} className={cn('btn-primary', mutation.isPending && 'opacity-70')}>
          <Upload className="h-4 w-4" />
          {mutation.isPending ? t('review.importing') : t('review.pgn.submit')}
        </button>
      </div>
    </div>
  );
}
