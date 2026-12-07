import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE, MIN_HEIGHT, MIN_WIDTH, clampState } from './windowState.js';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const right = { x: 1920, y: 0, width: 2560, height: 1400 };

describe('clampState', () => {
  it('falls back to the default for garbage', () => {
    expect(clampState(undefined, [primary])).toEqual(DEFAULT_STATE);
    expect(clampState('nope', [primary])).toEqual(DEFAULT_STATE);
    expect(clampState({ width: 'x', height: null }, [primary])).toEqual(DEFAULT_STATE);
  });

  it('enforces the minimum and the largest display size', () => {
    expect(clampState({ width: 100, height: 100 }, [primary])).toMatchObject({ width: MIN_WIDTH, height: MIN_HEIGHT });
    expect(clampState({ width: 9000, height: 9000 }, [primary, right])).toMatchObject({ width: 2560, height: 1400 });
  });

  it('keeps a position whose title strip is on a display', () => {
    expect(clampState({ x: 2000, y: 100, width: 1200, height: 800, maximized: true }, [primary, right])).toEqual({
      x: 2000,
      y: 100,
      width: 1200,
      height: 800,
      maximized: true,
    });
  });

  it('drops a position on a display that is gone', () => {
    const s = clampState({ x: 2000, y: 100, width: 1200, height: 800 }, [primary]);
    expect(s.x).toBeUndefined();
    expect(s.y).toBeUndefined();
  });

  it('drops a position whose title bar is above every display', () => {
    expect(clampState({ x: 100, y: -500, width: 1200, height: 800 }, [primary]).x).toBeUndefined();
  });
});
