import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { adjacentMoment, fastForwardDelay, firstSentence, gameHeadline, moveLabel, turningPoint, winnerOf, type StoryMoment } from './gameStory';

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

  it('says who won and where it turned — no accuracy numbers', () => {
    expect(gameHeadline({ ...base, result: '1-0', userColor: 'white', moments: [m(30, 'blunder', 40, 'Bxf7')] }, t))
      .toBe("You won. The game turned here: on move 15 your opponent made a serious mistake. Let's see what happened.");
    expect(gameHeadline({ ...base, result: '0-1', userColor: 'white', moments: [m(29, 'mistake', 25, 'Nd5')] }, t))
      .toBe("You lost. The game turned here: on move 15 you made a serious mistake. Let's see what happened.");
  });

  it('knows who won a stored game, whose result is "win" or "loss" and not "1-0"', () => {
    // Every imported or played game is stored this way, and the coach called
    // all of them unfinished.
    expect(gameHeadline({ ...base, result: 'win', userColor: 'white', moments: [m(42, 'miss', 33, 'Nd8')] }, t))
      .toBe("You won. The game turned here: on move 21 your opponent let a big chance go. Let's see what happened.");
    expect(gameHeadline({ ...base, result: 'loss', userColor: 'black' }, t)).toMatch(/^You lost/);
    expect(winnerOf('win', 'black')).toBe('black');
    expect(winnerOf('loss', 'black')).toBe('white');
    expect(winnerOf('draw', 'white')).toBe('draw');
    expect(winnerOf('*', 'white')).toBeNull();
    expect(winnerOf('win', null)).toBeNull();
  });

  it('praises a game without a big mistake', () => {
    expect(gameHeadline({ ...base, result: '1/2-1/2', userColor: 'black' }, t))
      .toBe('A draw, with no big mistakes — well played.');
  });

  it('speaks neutrally when the game is not the player’s', () => {
    expect(gameHeadline({ ...base, result: '0-1', userColor: null, accuracyBlack: 92, moments: [m(21, 'miss', 30, 'Rc1')] }, t))
      .toBe("Kid won. The game turned here: on move 11 White let a big chance go. Let's see what happened.");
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
