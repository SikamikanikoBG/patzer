// Tells you when there is a newer Patzer. A self-hosted app can't update
// itself — and shouldn't — but it can stop you finding out six months late that
// the thing you wanted was fixed in July.
//
// Deliberately quiet: a chip next to the version, and a small card in the
// corner that you see once per version (per browser). Layout keeps the card off
// the pages with a board. The server does the checking, at most once every six
// hours, and it can be turned off in Admin → System.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpCircle, RotateCw, X } from 'lucide-react';
import type { Update } from '../lib/useUpdate';
import { cn } from '../lib/utils';

const DISMISS_KEY = 'update.dismissed';

const linkClass = 'inline-flex items-center gap-1 rounded-full bg-gold-500/15 px-2 py-0.5 text-[11px] font-semibold text-gold-700 hover:bg-gold-500/25 dark:text-gold-400';

/** Next to the version: what is new, and the way to it. */
export function UpdateChip({ update, className }: { update: Update | null; className?: string }) {
  const { t } = useTranslation();
  if (!update) return null;
  if (update.kind === 'reload') {
    return (
      <button type="button" onClick={() => window.location.reload()} className={cn(linkClass, className)} title={t('update.reloadBody', { latest: update.latest })}>
        <RotateCw className="h-3 w-3" /> {t('update.reload')}
      </button>
    );
  }
  const label = <><ArrowUpCircle className="h-3 w-3" /> {t('update.newAvailable', { latest: update.latest })}</>;
  return update.url
    ? <a href={update.url} target="_blank" rel="noreferrer" className={cn(linkClass, className)} title={t('update.whatsNew')}>{label}</a>
    : <span className={cn(linkClass, className)}>{label}</span>;
}

export default function UpdateNotice({ update }: { update: Update | null }) {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try { return localStorage.getItem(DISMISS_KEY); } catch { return null; }
  });
  if (!update) return null;
  const key = update.kind === 'reload' ? `reload-${update.latest}` : update.latest;
  if (dismissed === key) return null;

  function dismiss() {
    setDismissed(key);
    try { localStorage.setItem(DISMISS_KEY, key); } catch { /* ignore */ }
  }

  return (
    <div
      role="status"
      // Above the tab bar on a phone, above the footer on a computer.
      className="card fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] end-3 z-20 flex w-72 max-w-[calc(100vw-1.5rem)] items-start gap-2.5 ring-1 ring-gold-500/60 p-3 text-sm shadow-lift lg:bottom-12"
    >
      <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" />
      <div className="min-w-0 flex-1 text-chesscom-800 dark:text-chesscom-100">
        {update.kind === 'reload'
          ? t('update.reloadBody', { latest: update.latest })
          : t('update.available', { latest: update.latest, current: update.current })}
        {update.kind === 'release' && <div className="mt-0.5 text-xs text-chesscom-500">{t('update.how')}</div>}
        <div className="mt-1.5">
          {update.kind === 'reload' ? (
            <button type="button" onClick={() => window.location.reload()} className="font-semibold text-gold-700 hover:underline dark:text-gold-400">{t('update.reload')}</button>
          ) : update.url && (
            <a href={update.url} target="_blank" rel="noreferrer" className="font-semibold text-gold-700 hover:underline dark:text-gold-400">{t('update.whatsNew')}</a>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        className="-me-1 -mt-1 shrink-0 rounded-md p-1 text-chesscom-500 hover:bg-black/5 dark:hover:bg-white/10"
        title={t('update.dismiss')}
        aria-label={t('update.dismiss')}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
