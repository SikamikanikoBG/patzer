// The coach next to a puzzle: the task, what is wrong with the move you tried,
// and what the solution does — the same teacher as in Game Review.

import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import CoachBubble, { DemoButtons, demoText } from './CoachBubble';
import type { CoachMood } from './CoachCharacter';
import type { usePuzzleCoach } from '../lib/usePuzzleCoach';

export default function PuzzleCoach({ coach, status, icon, mood, pointing, busy }: {
  coach: ReturnType<typeof usePuzzleCoach>;
  /** Where the puzzle stands: "White to move …", "Solved!". */
  status: string;
  icon?: ReactNode;
  mood?: CoachMood;
  pointing?: boolean;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const { demo, text } = coach;
  const title = demo ? t(demo.kind === 'played' ? 'review.teacher.demo.played' : 'review.teacher.demo.better') : text ? status : null;
  return (
    <CoachBubble
      text={demo ? demoText(demo) : text ?? status}
      mood={mood}
      pointing={pointing}
      busy={busy || coach.thinking}
      size={64}
      steady={!!demo}
      bubbleKey={demo ? `demo-${demo.kind}` : status}
      icon={title ? undefined : icon}
      header={title && (
        <div className="mb-1 flex items-start gap-1.5 text-sm font-bold text-[#312e2b]">
          {!demo && icon}<span>{title}</span>
        </div>
      )}
    >
      <DemoButtons played={coach.played} better={coach.better} demo={demo} onDemo={coach.show} backLabel={t('train.coach.back')} />
    </CoachBubble>
  );
}
