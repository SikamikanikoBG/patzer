import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, Settings as SettingsIcon } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { cn } from '../lib/utils';
import GamesBrowser from '../components/GamesBrowser';
import PgnImportControl from '../components/PgnImportPanel';

type ImportSource = 'chesscom' | 'lichess';
type ImportLimit = 20 | 100 | 500 | 'all';

export default function Review() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [importMsg, setImportMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [importLimit, setImportLimit] = useState<ImportLimit>(20);

  const importMut = useMutation({
    mutationFn: ({ source, limit }: { source: ImportSource; limit: ImportLimit }) =>
      api.post<{ imported: number; total: number }>(
        `/api/games/import/${source}`,
        source === 'chesscom' ? (limit === 'all' ? { all: true } : { limit }) : { limit: 20 },
      ),
    onSuccess: (r) => {
      setImportMsg({ text: t('review.imported', { n: r.imported }) });
      qc.invalidateQueries({ queryKey: ['games'] });
      setTimeout(() => setImportMsg(null), 3000);
    },
    onError: (e) => {
      const code = (e as Error).message;
      setImportMsg({ text: t(`review.importError.${code}`, { defaultValue: t('review.importError.generic') }), error: true });
      setTimeout(() => setImportMsg(null), 6000);
    },
  });
  const sources: { source: ImportSource; username: string | null | undefined; label: string }[] = [
    { source: 'chesscom', username: user?.profile.chesscom_username, label: t('review.import') },
    { source: 'lichess', username: user?.profile.lichess_username, label: t('review.importLichess') },
  ];
  const linked = sources.filter((s) => s.username);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="page-h1">{t('review.title')}</h1>
          <p className="page-sub">{t('review.subtitle', { defaultValue: 'Browse, analyze and learn from your games.' })}</p>
        </div>
        {linked.length > 0 ? (
          <div className="flex flex-wrap gap-2 self-start sm:self-auto">
            {user?.profile.chesscom_username && (
              <select
                aria-label={t('review.importLimit')}
                title={t('review.importAllHint')}
                value={importLimit}
                onChange={(e) => setImportLimit(e.target.value === 'all' ? 'all' : Number(e.target.value) as 20 | 100 | 500)}
                className="input w-auto text-sm"
              >
                <option value="20">{t('review.importLimit20')}</option>
                <option value="100">{t('review.importLimit100')}</option>
                <option value="500">{t('review.importLimit500')}</option>
                <option value="all">{t('review.importLimitAll')}</option>
              </select>
            )}
            {linked.map((s) => (
              <button
                key={s.source}
                onClick={() => importMut.mutate({ source: s.source, limit: s.source === 'chesscom' ? importLimit : 20 })}
                disabled={importMut.isPending}
                className="btn-primary"
              >
                <Download className="h-4 w-4" />
                {importMut.isPending && importMut.variables?.source === s.source ? t('review.importing') : `${s.label} (@${s.username})`}
              </button>
            ))}
          </div>
        ) : (
          <Link to="/settings" className="btn-secondary text-sm">
            <SettingsIcon className="h-4 w-4" /> {t('review.setUsername', { defaultValue: 'Set Chess.com username' })}
          </Link>
        )}
      </header>

      {importMsg && (
        <div className={cn('rounded-md border px-4 py-2 text-sm', importMsg.error
          ? 'border-bad/30 bg-bad/10 text-bad'
          : 'border-board-dark/30 bg-board-dark/10 text-board-dark dark:text-chesscom-100')}>
          {importMsg.text}
        </div>
      )}

      <PgnImportControl onDone={(message) => {
        setImportMsg(message);
        setTimeout(() => setImportMsg(null), 6000);
      }} />

      <GamesBrowser />
    </div>
  );
}
