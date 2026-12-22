import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatArrivalTime } from '../src/features/navigation/route-progress.js';
import { useMinuteClock } from '../src/lib/use-minute-clock.js';
import { runHook } from './hook-runner.js';

vi.mock('react', async () => (await import('./hook-runner.js')).react);

const MINUTE_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 27, 12, 0));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the clock behind on-screen times', () => {
  it('moves the arrival time of a route preview that stays open', () => {
    const route = { durationSeconds: 20 * 60 };
    const clock = runHook((subject: typeof route) => useMinuteClock(subject), route);
    const arrival = () => formatArrivalTime(route.durationSeconds, clock.result());
    expect(arrival()).toContain('12:20');
    vi.advanceTimersByTime(15 * MINUTE_MS);
    expect(arrival()).toContain('12:35');
    clock.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads the time again at once when its subject changes, even when it does not tick', () => {
    const clock = runHook((id: string) => useMinuteClock(id, false), 'first' as string);
    vi.advanceTimersByTime(5 * MINUTE_MS);
    expect(clock.result().getMinutes()).toBe(0);
    clock.render('second');
    expect(clock.result().getMinutes()).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });
});
