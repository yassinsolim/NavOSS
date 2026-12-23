import { describe, expect, it } from 'vitest';

import { roadEventsEmptyState } from '../src/features/map/road-events-empty';

describe('an empty road-events list', () => {
  it('says there are none only when every source is up to date', () => {
    expect(roadEventsEmptyState([{ tone: 'neutral' }, { tone: 'neutral' }], false).title).toBe(
      'No road events',
    );
  });

  it('does not claim a clear road while one source is unavailable or stale', () => {
    const state = roadEventsEmptyState([{ tone: 'neutral' }, { tone: 'warning' }], false);
    expect(state.title).toBe('No events received');
    expect(state.message).toContain('may be missing');
    expect(state.visual).toEqual({ android: 'info', ios: 'info.circle' });
  });

  it('does not claim a clear road while the last refresh failed', () => {
    expect(roadEventsEmptyState([{ tone: 'neutral' }], true).title).toBe('No events received');
  });
});
