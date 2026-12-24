// @vitest-environment happy-dom

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import LessonBoard from "./LessonBoard";

const { setShapes, setAutoShapes, set, selectSquare, drawableChange } = vi.hoisted(() => ({
  setShapes: vi.fn(),
  setAutoShapes: vi.fn(),
  set: vi.fn(),
  selectSquare: vi.fn(),
  drawableChange: vi.fn(),
}));

vi.mock("chessground", () => ({
  Chessground: vi.fn((_element, config) => {
    drawableChange.mockImplementation(config.drawable.onChange);

    return {
      set,
      setShapes,
      setAutoShapes,
      selectSquare,
      destroy: vi.fn(),
    };
  }),
}));

describe("LessonBoard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const userArrow = {
    orig: "e2",
    dest: "e4",
    brush: "green",
  };

  it("renders the chessboard container", () => {
    const { container } = render(
      <LessonBoard
        fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        orientation="white"
      />,
    );

    expect(container.firstChild).not.toBeNull();
  });

  it("preserves user-drawn annotations when the board updates", () => {
    const { rerender } = render(
      <LessonBoard
        fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        orientation="white"
      />,
    );

    // Simulate the user drawing an arrow.
    drawableChange([userArrow]);

    // Simulate the lesson moving to a new position.
    rerender(
      <LessonBoard
        fen="rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        orientation="white"
        shapes={[{ orig: "a2", dest: "a4", brush: "green" }]}
      />,
    );

    // The user's arrow should have been restored.
    expect(setShapes).toHaveBeenLastCalledWith([userArrow]);
  });
});
