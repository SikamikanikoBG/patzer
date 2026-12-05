import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { adjacentMoment, fastForwardDelay, firstSentence, gameHeadline, moveLabel, turningPoint, type StoryMoment } from './gameStory';

beforeAll(async () => { await i18n.changeLanguage('en'); });
const t = (k: string, o?: Record<string, unknown>) => String(i18n.t(k, o as never));

const m = (ply: number, classification: StoryMoment['classification'], win_pct_delta: number, san = 'Qxe5'): StoryMoment => ({
  ply, side: ply % 2 === 1 ? 'white' : 'black', san, classification, win_pct_delta,
});

describe('turningPoint', () => {
  it('picks the real error with the biggest swing', () => {
    const tp = turningPoint([m(10, 'inaccuracy', 40), m(21, 'mistake', 18), m(30, 'blunder', 35), m(31, 'brilliant', 50)]);
    expect(tp?.ply).toBe(30);
  });
  it('is null when nobody erred', () => {
    expect(turningPoint([m(5, 'great', 20), m(8, 'inaccuracy', 9)])).toBeNull();
  });
});

describe('moveLabel', () => {
  it('numbers white and black moves', () => {
    expect(moveLabel({ ply: 45, san: 'Qxe5' })).toBe('23.Qxe5');
    expect(moveLabel({ ply: 46, san: 'Rd8' })).toBe('23…Rd8');
  });
});

describe('firstSentence', () => {
  it('takes the first sentence as plain text', () => {
    expect(firstSentence('**A sharp game.** White won after 23. Qxe5 blundered.')).toBe('A sharp game.');
  });
  it('does not stop at a move number', () => {
    expect(firstSentence('The game turned at 23. Qxe5, a blunder. Then it was over.')).toBe('The game turned at 23. Qxe5, a blunder.');
  });
  it('strips model reasoning', () => {
    expect(firstSentence('<think>hmm</think>You won cleanly. Well done.')).toBe('You won cleanly.');
  });
  it('is null for empty text', () => { expect(firstSentence('  ')).toBeNull(); });
});

describe('gameHeadline', () => {
  const base = { white: 'Dad', black: 'Kid', accuracyWhite: 87.4, accuracyBlack: 61.2, moments: [] as StoryMoment[] };

  it('says who won, with the turning point from the player’s side', () => {
    expect(gameHeadline({ ...base, result: '1-0', userColor: 'white', moments: [m(30, 'blunder', 40, 'Bxf7')] }, t))
      .toBe("You won with 87% accuracy; the turning point was your opponent's 15…Bxf7 (Blunder).");
    expect(gameHeadline({ ...base, result: '0-1', userColor: 'white', moments: [m(29, 'mistake', 25, 'Nd5')] }, t))
      .toBe("You lost with 87% accuracy against your opponent's 61%; the turning point was your 15.Nd5 (Mistake).");
  });

  it('praises a game without a big mistake', () => {
    expect(gameHeadline({ ...base, result: '1/2-1/2', userColor: 'black' }, t))
      .toBe('A draw — 61% accuracy for you, 87% for your opponent, with no big mistakes.');
  });

  it('speaks neutrally when the game is not the player’s', () => {
    expect(gameHeadline({ ...base, result: '0-1', userColor: null, accuracyBlack: 92, moments: [m(21, 'miss', 30, 'Rc1')] }, t))
      .toBe("Kid won with 92% accuracy; the turning point was White's 11.Rc1 (Miss).");
  });

  it('prefers the AI report’s own first sentence', () => {
    expect(gameHeadline({ ...base, result: '1-0', userColor: 'white', aiSummary: 'A wild attack decided it. More text.' }, t))
      .toBe('A wild attack decided it.');
  });
});

describe('adjacentMoment', () => {
  const plies = [30, 9, 21];
  it('steps forward and back between key moments', () => {
    expect(adjacentMoment(plies, 0, 1)).toBe(9);
    expect(adjacentMoment(plies, 9, 1)).toBe(21);
    expect(adjacentMoment(plies, 30, 1)).toBeNull();
    expect(adjacentMoment(plies, 30, -1)).toBe(21);
    expect(adjacentMoment(plies, 25, -1)).toBe(21);
    expect(adjacentMoment(plies, 9, -1)).toBeNull();
  });
});

describe('fastForwardDelay', () => {
  it('keeps short hops readable and long jumps short', () => {
    expect(fastForwardDelay(2)).toBe(220);
    expect(fastForwardDelay(-10)).toBe(150);
    expect(fastForwardDelay(60)).toBe(70);
  });
});
