import { describe, expect, it, vi } from 'vitest';

import { useStableCallback } from '../src/lib/use-stable-callback.js';
import { runHook } from './hook-runner.js';

vi.mock('react', async () => (await import('./hook-runner.js')).react);

describe('useStableCallback', () => {
  it('runs the closure the hook most recently saw, across renders', () => {
    const calls: number[] = [];
    const subject = runHook(
      (value: number) => useStableCallback(() => calls.push(value)),
      1 as number,
    );
    expect(calls).toEqual([]);
    subject.render(2);
    subject.result()();
    expect(calls).toEqual([2]);
    subject.render(9);
    subject.result()();
    expect(calls).toEqual([2, 9]);
  });

  it('forwards every argument to the wrapped callback', () => {
    const subject = runHook(
      (multiplier: number) => useStableCallback((base: number) => base * multiplier),
      3 as number,
    );
    subject.render(5);
    expect(subject.result()(4)).toBe(20);
  });
});
