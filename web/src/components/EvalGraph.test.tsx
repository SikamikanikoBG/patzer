// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import EvalGraph from './EvalGraph';

afterEach(cleanup);

const evals = [30, 25, 40, -180, 60, 900].map((cp, i) => ({ ply: i + 1, cp }));

describe('EvalGraph', () => {
  // The SVG uses preserveAspectRatio="none" and is stretched to the panel's
  // width, so anything round drawn inside it comes out as an ellipse. Markers
  // and the current-move dot are HTML elements over the chart instead.
  it('draws markers and the current-move dot outside the stretched SVG', () => {
    const { container } = render(
      <EvalGraph evals={evals} current={4} markers={[{ ply: 4, classification: 'blunder' }, { ply: 5, classification: 'mistake' }]} />,
    );
    expect(container.querySelectorAll('svg circle')).toHaveLength(0);
    const dots = container.querySelectorAll('span.rounded-full');
    expect(dots).toHaveLength(3);
    for (const dot of dots) {
      const { left, top } = (dot as HTMLElement).style;
      expect(left).toMatch(/%$/);
      expect(top).toMatch(/%$/);
    }
  });

  it('keeps the chart left to right and 128px tall by default', () => {
    const { container } = render(<EvalGraph evals={evals} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute('dir')).toBe('ltr');
    expect(root.style.height).toBe('128px');
  });

  // The more White is winning, the bigger the white area, as on the eval bar.
  it('gives White the space under the line and Black the space over it', () => {
    const { container } = render(<EvalGraph evals={[{ ply: 1, cp: 600 }, { ply: 2, cp: 600 }]} />);
    const area = (side: string) => {
      const ys = [...container.querySelector(`[data-side="${side}"]`)!.getAttribute('d')!.matchAll(/,([\d.]+)/g)].map((m) => Number(m[1]));
      return Math.max(...ys) - Math.min(...ys);
    };
    expect(area('white')).toBeGreaterThan(80);
    expect(area('black')).toBeLessThan(20);
  });
});
