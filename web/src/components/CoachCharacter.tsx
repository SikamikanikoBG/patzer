// The Game Review coach: a small cartoon teacher with a body, Patzer's own
// character (an amber pony-knight in a green cardigan and glasses). It
// breathes and blinks while idle, moves its mouth and gestures while it
// talks, raises an arm to point at a key moment, and its face follows the
// mood of what it is saying. Pure SVG + CSS keyframes (index.css, `coach-*`);
// all motion stops under prefers-reduced-motion.

import { cn } from '../lib/utils';

export type CoachMood = 'neutral' | 'happy' | 'worried' | 'surprised';

interface Props {
  mood?: CoachMood;
  /** Mouth moves and the arm gestures. */
  talking?: boolean;
  /** Arm raised, pointing at the board. */
  pointing?: boolean;
  /** Fast-forwarding: a quick bob, eyes on the board. */
  busy?: boolean;
  size?: number;
  className?: string;
}

const BROWS: Record<CoachMood, [string, string]> = {
  neutral: ['M32 37 Q39 34 46 37', 'M54 37 Q61 34 68 37'],
  happy: ['M32 35 Q39 30 46 34', 'M54 34 Q61 30 68 35'],
  worried: ['M32 38 Q40 37 46 33', 'M54 33 Q60 37 68 38'],
  surprised: ['M32 32 Q39 27 46 31', 'M54 31 Q61 27 68 32'],
};

function Mouth({ mood }: { mood: CoachMood }) {
  switch (mood) {
    case 'happy':
      return <path d="M42 66 Q50 77 58 66 Z" fill="#7a2e1f" stroke="#3b2414" strokeWidth="1.4" strokeLinejoin="round" />;
    case 'worried':
      return <path d="M43 71 Q50 65.5 57 71" fill="none" stroke="#3b2414" strokeWidth="2.2" strokeLinecap="round" />;
    case 'surprised':
      return <ellipse cx="50" cy="69" rx="3.6" ry="4.6" fill="#7a2e1f" stroke="#3b2414" strokeWidth="1.3" />;
    default:
      return <path d="M43 67.5 Q50 72.5 57 67.5" fill="none" stroke="#3b2414" strokeWidth="2.2" strokeLinecap="round" />;
  }
}

export default function CoachCharacter({ mood = 'neutral', talking, pointing, busy, size = 72, className }: Props) {
  const [browL, browR] = BROWS[mood];
  return (
    <svg
      viewBox="0 0 100 130"
      width={size}
      height={(size * 130) / 100}
      aria-hidden="true"
      data-testid="coach-character"
      data-mood={mood}
      className={cn(
        'coach shrink-0 overflow-visible',
        `coach-${mood}`,
        talking && 'coach-talking',
        pointing && 'coach-point',
        busy && 'coach-busy',
        className,
      )}
    >
      <g className="coach-root">
        {/* Shadow on the floor */}
        <ellipse cx="50" cy="128" rx="30" ry="2.5" fill="#000" opacity="0.18" />

        <g className="coach-body">
          {/* Left arm (resting) */}
          <g className="coach-arm-l">
            <path d="M33 93 C25 101 23 112 25 121" fill="none" stroke="#4f7f37" strokeWidth="9" strokeLinecap="round" />
            <circle cx="25" cy="122" r="5" fill="#f4ad3d" stroke="#c98417" strokeWidth="1" />
          </g>
          {/* Torso: cardigan, shirt collar and bow tie */}
          <path d="M23 130 C23 101 32 86 50 86 C68 86 77 101 77 130 Z" fill="#5d9443" />
          <path d="M44 87 L50 130 L56 87 Z" fill="#f4f1ea" />
          <path d="M50 87 L50 130" stroke="#4f7f37" strokeWidth="1.2" />
          <circle cx="50" cy="106" r="1.4" fill="#3c6229" />
          <circle cx="50" cy="116" r="1.4" fill="#3c6229" />
          <path d="M43 86 L50 95 L57 86" fill="none" stroke="#e8e3d8" strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M50 92 L43.5 88.5 L43.5 95.5 Z M50 92 L56.5 88.5 L56.5 95.5 Z" fill="#e0901f" />
          <circle cx="50" cy="92" r="1.8" fill="#c27613" />
          {/* Right arm: rests, or points at the board */}
          <g className="coach-arm-r">
            <path d="M67 93 C75 101 77 112 75 121" fill="none" stroke="#5d9443" strokeWidth="9" strokeLinecap="round" />
            <circle cx="75" cy="122" r="5" fill="#f4ad3d" stroke="#c98417" strokeWidth="1" />
          </g>
          {/* Neck */}
          <rect x="45" y="76" width="10" height="11" rx="3" fill="#e89a2c" />

          <g className="coach-head">
            {/* Ears */}
            <path d="M30 35 L26 15 L41 27 Z" fill="#f4ad3d" stroke="#c98417" strokeWidth="1.2" strokeLinejoin="round" />
            <path d="M31 31 L29 20 L37 27 Z" fill="#f7c9a0" />
            <path d="M70 35 L74 15 L59 27 Z" fill="#f4ad3d" stroke="#c98417" strokeWidth="1.2" strokeLinejoin="round" />
            <path d="M69 31 L71 20 L63 27 Z" fill="#f7c9a0" />
            {/* Head */}
            <ellipse cx="50" cy="52" rx="26" ry="27" fill="#f4ad3d" stroke="#c98417" strokeWidth="1.2" />
            {/* Mane */}
            <path d="M36 30 Q38 15 46 25 Q49 11 54 24 Q61 13 64 29 Q57 24 50 27 Q43 24 36 30 Z" fill="#6b3f1d" />
            {/* Muzzle */}
            <ellipse cx="50" cy="66" rx="15" ry="10.5" fill="#fbd9a4" />
            <ellipse cx="45.5" cy="61.5" rx="1.3" ry="1" fill="#8a5a2b" />
            <ellipse cx="54.5" cy="61.5" rx="1.3" ry="1" fill="#8a5a2b" />
            {/* Cheeks */}
            <ellipse cx="29" cy="61" rx="4" ry="2.4" fill="#f27a6b" opacity="0.45" />
            <ellipse cx="71" cy="61" rx="4" ry="2.4" fill="#f27a6b" opacity="0.45" />
            {/* Eyes (blink as a group) */}
            <g className="coach-eyes">
              <ellipse cx="40" cy="48" rx="5.5" ry="6.5" fill="#fff" />
              <ellipse cx="60" cy="48" rx="5.5" ry="6.5" fill="#fff" />
              <g className="coach-pupils">
                <circle cx="40.8" cy="49" r="3.1" fill="#2a1a0e" />
                <circle cx="60.8" cy="49" r="3.1" fill="#2a1a0e" />
                <circle cx="41.9" cy="47.6" r="1" fill="#fff" />
                <circle cx="61.9" cy="47.6" r="1" fill="#fff" />
              </g>
            </g>
            {/* Glasses */}
            <circle cx="40" cy="48" r="8.6" fill="none" stroke="#2b2b2b" strokeWidth="1.9" />
            <circle cx="60" cy="48" r="8.6" fill="none" stroke="#2b2b2b" strokeWidth="1.9" />
            <path d="M48.4 47 Q50 45.2 51.6 47" fill="none" stroke="#2b2b2b" strokeWidth="1.9" />
            {/* Brows */}
            <path className="coach-brow" d={browL} fill="none" stroke="#6b3f1d" strokeWidth="2.4" strokeLinecap="round" />
            <path className="coach-brow" d={browR} fill="none" stroke="#6b3f1d" strokeWidth="2.4" strokeLinecap="round" />
            {/* Mouth: the mood's shape, or an open mouth that moves while talking */}
            {talking
              ? <ellipse className="coach-mouth-talk" cx="50" cy="69" rx="4.6" ry="3.8" fill="#7a2e1f" stroke="#3b2414" strokeWidth="1.3" />
              : <Mouth mood={mood} />}
          </g>
        </g>
      </g>
    </svg>
  );
}
