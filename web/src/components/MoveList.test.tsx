// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MoveList from './MoveList';
import type { PhaseSplit } from '../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

const moves = ['f5', 'Bxd4', 'Qxd4', 'Kb1', 'Qd1+'].map((san, i) => ({ ply: i + 1, san }));
const phase = (from_ply: number) => ({ from_ply, to_ply: 99, accuracy_white: 0, accuracy_black: 0, acpl_white: 0, acpl_black: 0 });

describe('MoveList', () => {
  it('puts a phase divider above the row its first ply is in, for a game starting with Black at move 10', () => {
    // Plies: 10… f5 | 11. Bxd4 Qxd4 | 12. Kb1 Qd1+ — the middlegame starts at ply 4 (12. Kb1).
    const phaseSplit: PhaseSplit = { opening: phase(1), middlegame: phase(4), endgame: null };
    render(<MoveList moves={moves} current={0} onSelect={() => {}} phaseSplit={phaseSplit} startsBlack startMoveNumber={10} />);

    const divider = screen.getByText('review.middlegame');
    expect(divider.nextElementSibling).toBe(screen.getByText('12.').parentElement);
  });

  it('says in the title, not only with a picture, that side lines leave at a move', () => {
    render(<MoveList moves={moves} current={0} onSelect={() => {}} branches={new Map([[2, 2]])} />);
    const bxd4 = screen.getByRole('button', { name: 'Bxd4' });
    expect(bxd4.getAttribute('title')).toBe('lab.variationsHere');
    expect(screen.getByTestId('branch-mark').getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('button', { name: 'f5' }).getAttribute('title')).toBeNull();
  });

  it('numbers from 1 with White first, as before', () => {
    const phaseSplit: PhaseSplit = { opening: phase(1), middlegame: phase(3), endgame: null };
    render(<MoveList moves={moves} current={0} onSelect={() => {}} phaseSplit={phaseSplit} />);

    expect(screen.getByText('review.middlegame').nextElementSibling).toBe(screen.getByText('2.').parentElement);
  });
});
