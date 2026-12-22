import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startOverlayLoad } from '../src/features/map/overlay-load.js';
import { NavOssApiError } from '../src/lib/api.js';

describe('startOverlayLoad', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks again after an outage or a lost connection until the layer arrives', async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new NavOssApiError('unavailable', 503))
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValue('cameras');
    const publish = vi.fn();
    startOverlayLoad(load, publish);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(load).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(publish.mock.calls).toEqual([['cameras']]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it.each([400, 404])('stops asking a server that answers %i', async (status) => {
    const load = vi.fn(() => Promise.reject(new NavOssApiError('no such dataset', status)));
    startOverlayLoad(load, vi.fn());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('publishes nothing for a region the driver has left', async () => {
    const answer = Promise.withResolvers<string>();
    const publish = vi.fn();
    const stop = startOverlayLoad(() => answer.promise, publish);
    stop();
    answer.resolve('cameras');
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).not.toHaveBeenCalled();
  });

  it('stops waiting to try again when the driver leaves the region', async () => {
    const load = vi.fn(() => Promise.reject(new NavOssApiError('unavailable', 503)));
    const stop = startOverlayLoad(load, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
