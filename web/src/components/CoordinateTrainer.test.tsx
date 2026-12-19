// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import CoordinateTrainer from './CoordinateTrainer';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The square the "find" round is asking for, read off the side panel. */
function asked(): string {
  const label = screen.getByText('Click this square');
  return label.nextElementSibling!.textContent!;
}

describe('CoordinateTrainer', () => {
  it('scores a click on the asked square and counts a wrong one as a mistake', () => {
    render(<CoordinateTrainer />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const first = asked();
    expect(first).toMatch(/^[a-h][1-8]$/);
    const board = document.querySelector('.grid-cols-8')!;
    const square = (name: string) => board.querySelectorAll('button')[squareIndex(name)]!;

    fireEvent.click(square(first));
    expect(screen.getByText('Score').nextElementSibling!.textContent).toBe('1');
    expect(asked()).not.toBe(first);

    const wrong = asked() === 'a1' ? 'h8' : 'a1';
    fireEvent.click(square(wrong));
    expect(screen.getByText('Mistakes').nextElementSibling!.textContent).toBe('1');
  });

  it('ends the round after 30 seconds and keeps the best score', () => {
    render(<CoordinateTrainer />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    const board = document.querySelector('.grid-cols-8')!;
    fireEvent.click(board.querySelectorAll('button')[squareIndex(asked())]!);

    for (let i = 0; i < 30; i++) act(() => { vi.advanceTimersByTime(1000); });

    expect(screen.getByText("Time's up!")).toBeTruthy();
    expect(screen.getByText('New best!')).toBeTruthy();
    expect(localStorage.getItem('train.coords.best.find')).toBe('1');
  });

  it('accepts a typed square name in "name the square" mode', () => {
    render(<CoordinateTrainer />);
    fireEvent.click(screen.getByRole('button', { name: 'Name the square' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    // The asked square is the one lit up in gold; with coordinates off its
    // name isn't on the board, so read it from the button's position.
    const board = document.querySelector('.grid-cols-8')!;
    const index = [...board.querySelectorAll('button')].findIndex((b) => b.className.includes('bg-gold-500'));
    expect(index).toBeGreaterThanOrEqual(0);

    fireEvent.change(screen.getByPlaceholderText('e.g. e4'), { target: { value: nameOf(index).toUpperCase() } });
    expect(screen.getByText('Score').nextElementSibling!.textContent).toBe('1');
  });
});

// White's view: a8 is the top-left button, h1 the bottom-right.
function squareIndex(name: string): number {
  return (8 - Number(name[1])) * 8 + (name.charCodeAt(0) - 97);
}
function nameOf(index: number): string {
  return String.fromCharCode(97 + (index % 8)) + (8 - Math.floor(index / 8));
}
