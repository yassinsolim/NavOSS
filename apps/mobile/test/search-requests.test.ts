import { describe, expect, it } from 'vitest';

import { createSearchRequests } from '../src/features/map/search-requests.js';

describe('search requests', () => {
  it('lets only the newest request answer and aborts the one before it', () => {
    const requests = createSearchRequests();
    const first = requests.begin();
    const second = requests.begin();
    expect(first.signal.aborted).toBe(true);
    expect(first.isCurrent()).toBe(false);
    expect(second.signal.aborted).toBe(false);
    expect(second.isCurrent()).toBe(true);
  });

  it('does not let a replaced request cancel or settle its successor', () => {
    const requests = createSearchRequests();
    const first = requests.begin();
    const second = requests.begin();
    // The clean-up of an effect whose search was replaced runs after the new search began.
    first.cancel();
    first.settle();
    expect(second.isCurrent()).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(requests.isPending()).toBe(true);
  });

  it('stops work an answered request left for a later frame once the search is cancelled', () => {
    const requests = createSearchRequests();
    const request = requests.begin();
    request.settle();
    expect(requests.isPending()).toBe(false);
    expect(request.isCurrent()).toBe(true);
    requests.cancel();
    expect(request.isCurrent()).toBe(false);
  });

  it('has nothing pending after a cancellation', () => {
    const requests = createSearchRequests();
    expect(requests.isPending()).toBe(false);
    const request = requests.begin();
    expect(requests.isPending()).toBe(true);
    request.cancel();
    expect(requests.isPending()).toBe(false);
    expect(request.signal.aborted).toBe(true);
  });
});
