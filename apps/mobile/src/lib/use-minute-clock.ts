import { useEffect, useState } from 'react';

const TICK_MS = 60_000;

/**
 * The current time for text on screen, refreshed every minute while `ticking` and at once when
 * `subject` changes. Text that reads the clock during render instead stays as first drawn: the
 * React Compiler caches it until one of its inputs changes, and time is not one of them.
 */
export function useMinuteClock(subject: unknown, ticking = true): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    setNow(new Date());
    if (!ticking) return undefined;
    const timer = setInterval(() => {
      setNow(new Date());
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [subject, ticking]);
  return now;
}
