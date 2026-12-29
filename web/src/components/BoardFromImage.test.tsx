// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../i18n';
import i18n from 'i18next';

const scanBoard = vi.hoisted(() => vi.fn());
vi.mock('../lib/boardRecognizer', () => ({ scanBoard }));

import BoardFromImage from './BoardFromImage';

const scan = (placement: string, over = {}) => ({
  placement, confidences: Array<number>(64).fill(1), reliable: true, preview: 'data:image/jpeg;base64,AA==', ...over,
});
const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';
const png = () => new File(['x'], 'board.png', { type: 'image/png' });

function setup() {
  const onPosition = vi.fn();
  render(<BoardFromImage onPosition={onPosition} />);
  return { onPosition, choose: () => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [png()] } }) };
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); scanBoard.mockReset(); });

describe('BoardFromImage', () => {
  it('puts the position on the board, and again when you change whose move it is', async () => {
    scanBoard.mockResolvedValue(scan(italian));
    const { onPosition, choose } = setup();
    choose();
    await waitFor(() => expect(onPosition).toHaveBeenLastCalledWith(`${italian} w KQkq - 0 1`, 'white', true));
    fireEvent.click(screen.getByRole('group', { name: 'To move' }).querySelectorAll('button')[1]!);
    expect(onPosition).toHaveBeenLastCalledWith(`${italian} b KQkq - 0 1`, 'white', true);
  });

  it('reads a pasted picture and leaves pasted text alone', async () => {
    scanBoard.mockResolvedValue(scan(italian));
    const { onPosition } = setup();
    const paste = (files: File[]) => {
      const e = new Event('paste', { bubbles: true, cancelable: true });
      Object.assign(e, { clipboardData: { files } });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(paste([])).toBe(false);
    expect(paste([png()])).toBe(true);
    await waitFor(() => expect(onPosition).toHaveBeenCalledTimes(1));
  });

  it('names the squares it is not sure about', async () => {
    const confidences = Array<number>(64).fill(1);
    confidences[0] = 0.3;
    scanBoard.mockResolvedValue(scan(italian, { confidences, reliable: false }));
    setup().choose();
    expect((await screen.findByRole('alert')).textContent).toContain('a1');
  });

  it('hands over an impossible position to correct, not to play', async () => {
    scanBoard.mockResolvedValue(scan('8/8/8/8/8/8/8/4K3'));
    const { onPosition, choose } = setup();
    choose();
    await waitFor(() => expect(onPosition).toHaveBeenCalledWith('8/8/8/8/8/8/8/4K3 w - - 0 1', 'white', false));
    expect(screen.getByRole('alert').textContent).toContain('Correct the FEN');
  });

  it('says so when there is no board, the file is no picture, or the reader fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { onPosition, choose } = setup();
    scanBoard.mockResolvedValueOnce(null);
    choose();
    await screen.findByText(/No chessboard found/);
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('decode'));
    choose();
    await screen.findByText(/can't be opened as a picture/);
    scanBoard.mockRejectedValueOnce(new Error('network'));
    choose();
    await screen.findByText(/didn't load/);
    expect(onPosition).not.toHaveBeenCalled();
  });
});
