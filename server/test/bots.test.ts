import { describe, expect, it } from 'vitest';
import { BOTS, botRates, findBot } from '../src/chess/bots.js';
import { BASELINE, pickHumanMove, styleBonus } from '../src/scout/model.js';

describe('bots with a name', () => {
  it('are the same on the server and in the web app', async () => {
    // A path in a variable: the web app is outside this project's rootDir.
    const web = '../../web/src/lib/bots';
    const { BOTS: webBots } = await import(web) as { BOTS: typeof BOTS };
    expect(webBots.map(({ id, name, rating, style }) => ({ id, name, rating, style }))).toEqual(BOTS);
  });

  it('are found by id only', () => {
    expect(findBot('bot-pip')?.name).toBe('Pip');
    for (const id of ['medium', 'toString', undefined, 7]) expect(findBot(id)).toBeNull();
  });

  it('lean toward the moves of their style', () => {
    const capture = { piece: 'n', capture: true, check: false, castle: null } as const;
    const quiet = { ...capture, capture: false };
    expect(styleBonus(botRates('grabber'), capture)).toBeGreaterThan(styleBonus(botRates('grabber'), quiet));
    expect(styleBonus(botRates('knights'), quiet)).toBeGreaterThan(0);
    expect(botRates('steady')).toEqual(BASELINE);
  });

  it('give away more the lower their rating', () => {
    const shape = { piece: 'p', capture: false, check: false, castle: null } as const;
    const cands = [{ uci: 'e2e4', cp: 50, shape }, { uci: 'h2h4', cp: -150, shape }];
    let seed = 1;
    const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const slips = (rating: number) => Array.from({ length: 2000 }, () => pickHumanMove(cands, BASELINE, rating, rng)).filter((m) => m === 'h2h4').length;
    expect(slips(400)).toBeGreaterThan(slips(1300));
    expect(slips(1300)).toBeGreaterThan(slips(2350));
  });
});
