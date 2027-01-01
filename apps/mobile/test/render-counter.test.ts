// Unit coverage for lib/render-counter.ts: the dev-only commit counter counts named renders,
// reports at most every two seconds, and is silent unless opted in. `useEffect` runs in place (the
// same in-place effect mock `bottom-sheet-close.test.ts` uses), so no renderer is needed.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useEffect: (effect: () => unknown) => effect(),
}));

import { useRenderCounter } from '../src/lib/render-counter';

function render(name: string): void {
  useRenderCounter(name);
}

describe('useRenderCounter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.env.EXPO_PUBLIC_NAVOSS_RENDER_COUNTS = '';
  });

  it('opted in: counts accumulate under the component name and report every two seconds', () => {
    vi.stubGlobal('__DEV__', true);
    vi.useFakeTimers();
    process.env.EXPO_PUBLIC_NAVOSS_RENDER_COUNTS = '1';
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => logs.push(String(line)));
    render('guide');
    render('guide');
    render('search');
    vi.advanceTimersByTime(2_000);
    expect(logs.at(-1)).toBe('[navoss:renders] guide=2 search=1');
    // a render after the report re-arms the throttle
    render('guide');
    vi.advanceTimersByTime(2_000);
    expect(logs.at(-1)).toBe('[navoss:renders] guide=3 search=1');
    expect(logs).toHaveLength(2);
  });

  it('not opted in: nothing is logged and no timer is armed', () => {
    vi.stubGlobal('__DEV__', true);
    vi.useFakeTimers();
    delete process.env.EXPO_PUBLIC_NAVOSS_RENDER_COUNTS;
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => logs.push(String(line)));
    render('guide');
    vi.advanceTimersByTime(60_000);
    expect(logs).toEqual([]);
  });
});
