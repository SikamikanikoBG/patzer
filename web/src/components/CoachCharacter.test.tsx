// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import CoachCharacter from './CoachCharacter';
import { moodFor } from './ReviewTeacher';

afterEach(cleanup);

describe('CoachCharacter', () => {
  it('wears its mood and what it is doing as classes the animations hang on', () => {
    const { getByTestId, rerender } = render(<CoachCharacter mood="worried" talking pointing />);
    const svg = getByTestId('coach-character');
    expect(svg.getAttribute('data-mood')).toBe('worried');
    expect([...svg.classList]).toEqual(expect.arrayContaining(['coach-worried', 'coach-talking', 'coach-point']));
    expect(svg.querySelector('.coach-mouth-talk')).toBeTruthy();
    rerender(<CoachCharacter mood="happy" />);
    expect([...getByTestId('coach-character').classList]).not.toContain('coach-talking');
    expect(getByTestId('coach-character').querySelector('.coach-mouth-talk')).toBeNull();
  });

  it('looks worried at errors and pleased at good moves', () => {
    expect(moodFor('blunder')).toBe('worried');
    expect(moodFor('miss')).toBe('worried');
    expect(moodFor('brilliant')).toBe('surprised');
    expect(moodFor('great')).toBe('happy');
    expect(moodFor('inaccuracy')).toBe('neutral');
  });
});
