import { useTranslation } from 'react-i18next';
import { Volume2, VolumeX } from 'lucide-react';
import { cn } from '../../lib/utils';

/** Switches reading every text aloud on and off (kids mode). */
export default function ReadToMe({ on, onToggle, compact = false }: { on: boolean; onToggle: () => void; /** Only the icon. */ compact?: boolean }) {
  const { t } = useTranslation();
  const Icon = on ? Volume2 : VolumeX;
  return (
    <button
      onClick={onToggle}
      aria-pressed={on}
      aria-label={t('learn.kid.readToMe')}
      title={compact ? t('learn.kid.readToMe') : undefined}
      className={cn(
        'inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full border-2 text-sm font-bold transition-colors',
        compact ? 'w-11' : 'px-4',
        on ? 'border-[#2f8fc4] bg-[#2f8fc4] text-white' : 'border-chesscom-200 bg-white text-chesscom-700 hover:border-[#2f8fc4] dark:border-chesscom-600 dark:bg-chesscom-800 dark:text-chesscom-100',
      )}
    >
      <Icon className="h-5 w-5" /> {!compact && t('learn.kid.readToMe')}
    </button>
  );
}
