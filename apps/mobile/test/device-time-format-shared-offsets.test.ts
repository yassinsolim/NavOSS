import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceDateTimeFormat } from '../src/lib/device-time-format.js';

const originalZone = process.env.TZ;
const clock = { hour: 'numeric', minute: '2-digit' } as const;

/** What the helper prints in `zone` after the app was already running in another one. */
function expectDeviceTime(zone: string, instant: number): string {
  process.env.TZ = zone;
  expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
  const text = deviceDateTimeFormat('en-CA', clock).format(instant);
  expect(text).toBe(new Intl.DateTimeFormat('en-CA', { ...clock, timeZone: zone }).format(instant));
  return text;
}

describe('zones that agree in January and July but not on the clock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  });

  it('follows the device between zones that change their clocks on different days', () => {
    // Israel moves its clocks on 27 March 2026, Greece on 29 March.
    const now = Date.UTC(2026, 2, 28, 12);
    vi.setSystemTime(now);
    const jerusalem = expectDeviceTime('Asia/Jerusalem', now);
    expect(expectDeviceTime('Europe/Athens', now)).not.toBe(jerusalem);
  });

  it('follows the device across a zone boundary while a later winter differs', () => {
    // Whatever the zone data says about British Columbia, the two answers must be each zone's own.
    vi.setSystemTime(Date.UTC(2026, 9, 30, 12));
    const december = Date.UTC(2026, 11, 15, 20);
    expectDeviceTime('America/Vancouver', december);
    expectDeviceTime('America/Los_Angeles', december);
  });
});
