import { describe, expect, it } from 'vitest';
import { GAMEPLAY_DEFAULTS, readGameplay } from './gameplay';

describe('readGameplay', () => {
  it('fills in the defaults around what was saved', () => {
    expect(readGameplay('{"auto_queen":true,"premoves":false}')).toEqual({ ...GAMEPLAY_DEFAULTS, auto_queen: true, premoves: false });
  });
  it.each([undefined, null, '', 'not json', 'null', '[]', '{"auto_queen":"yes","unknown":true}'])('survives %s', (json) => {
    expect(readGameplay(json)).toEqual(GAMEPLAY_DEFAULTS);
  });
});
