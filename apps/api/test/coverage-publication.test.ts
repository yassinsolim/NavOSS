// apps/api/test/coverage-publication.test.ts — unit coverage for coverage-publication.ts, which
// no other test file covers. The publication must publish only what answered, never remove a
// published province, and the published view must contain nothing before anything is published.
import { describe, expect, it, vi } from 'vitest';

import { createServiceCoverage, type ServiceCoverage } from '@navoss/contracts';

import type { CoverageReadiness } from '../src/coverage-readiness.js';
import {
  createCoveragePublication,
  createStaticCoveragePublication,
  publishedCoverageView,
} from '../src/coverage-publication.js';

const AB_BC = createServiceCoverage(['alberta', 'british-columbia']);
const allIds = (coverage: ServiceCoverage) => coverage.areas.map(({ id }) => id);

/** A readiness whose missingAreas() answers with the ids named here, one queue entry per call. */
function fakeReadiness(
  missingPerCall: readonly (readonly string[])[],
): CoverageReadiness & { calls(): number } {
  const answered: string[][] = [];
  return {
    calls: () => answered.length,
    missingAreas() {
      const missing = missingPerCall[Math.min(answered.length, missingPerCall.length - 1)] ?? [];
      answered.push([...missing]);
      return Promise.resolve(AB_BC.areas.filter(({ id }) => missing.includes(id)));
    },
  };
}

describe('coverage publication', () => {
  it('a static publication publishes everything immediately and never pends', async () => {
    const publication = createStaticCoveragePublication(AB_BC);
    expect(publication.current()?.areas).toEqual(AB_BC.areas);
    expect(publication.pending()).toEqual([]);
    expect(await publication.refresh()).toEqual(AB_BC);
    expect(await publication.missingNow()).toEqual([]);
    publication.close();
  });

  it('a readiness that keeps failing publishes nothing and the retries keep asking', async () => {
    let calls = 0;
    const failing: CoverageReadiness = {
      missingAreas() {
        calls += 1;
        return Promise.reject(new Error('valhalla down'));
      },
    };
    const publication = createCoveragePublication(AB_BC, failing, {
      retryMs: 0,
      startupMs: 0,
    });
    await publication.start();
    expect(publication.current()).toBeUndefined();
    expect(calls).toBeGreaterThan(0);
    publication.close();
  });

  it('a province answers once and is published for good — slow dependencies never un-publish', async () => {
    let clock = 0;
    const now = () => (clock += 10_000);
    const readiness = fakeReadiness([['british-columbia'], []]);
    const publication = createCoveragePublication(AB_BC, readiness, {
      minRefreshMs: 5_000,
      now,
      retryMs: 0,
      startupMs: 0,
    });
    await publication.start();
    const afterStart = publication.current();
    if (afterStart === undefined) throw new Error('alberta should be published after startup');
    expect(allIds(afterStart)).toEqual(['alberta']);
    expect(publication.pending().map(({ id }) => id)).toEqual(['british-columbia']);
    await publication.refresh();
    const complete = publication.current();
    if (complete === undefined) throw new Error('both provinces should be published after refresh');
    expect(allIds(complete)).toEqual(['alberta', 'british-columbia']);
    expect(publication.pending()).toEqual([]);
    publication.close();
  });

  it('a failed check publishes nothing new and the throttled refresh skips the re-check', async () => {
    let calls = 0;
    const failing: CoverageReadiness = {
      missingAreas() {
        calls += 1;
        return Promise.reject(new Error('valhalla down'));
      },
    };
    const now = vi.fn(() => 1_000);
    const publication = createCoveragePublication(AB_BC, failing, {
      minRefreshMs: 5_000,
      now,
      startupMs: 0,
    });
    await publication.start();
    expect(publication.current()).toBeUndefined();
    expect(calls).toBe(1); // startup forced a check
    // a request-triggered check within the throttle window does not even ask
    await publication.refresh();
    expect(calls).toBe(1);
    publication.close();
  });

  it('missingNow reports the still-missing provinces and records the ones that answered', async () => {
    const readiness = fakeReadiness([['british-columbia']]);
    const publication = createCoveragePublication(AB_BC, readiness, { startupMs: 0 });
    const missing = await publication.missingNow();
    expect(missing.map(({ id }) => id)).toEqual(['british-columbia']);
    const published = publication.current();
    if (published === undefined) throw new Error('alberta should be published after missingNow');
    expect(allIds(published)).toEqual(['alberta']);
    publication.close();
  });

  it('onChange reports the published and pending ids when publication advances', async () => {
    const changes: [readonly string[], readonly string[]][] = [];
    let clock = 0;
    const now = () => (clock += 10_000);
    const readiness = fakeReadiness([['british-columbia'], []]);
    const publication = createCoveragePublication(AB_BC, readiness, {
      minRefreshMs: 5_000,
      now,
      onChange: (published, pending) => changes.push([published, pending]),
      retryMs: 0,
      startupMs: 0,
    });
    await publication.start();
    await publication.refresh();
    expect(changes.length).toBe(2);
    expect(changes[0]).toEqual([['alberta'], ['british-columbia']]);
    expect(changes[1]).toEqual([['alberta', 'british-columbia'], []]);
    publication.close();
  });

  it('the published view contains nothing before publication and delegates after', async () => {
    const readiness = fakeReadiness([[]]);
    const publication = createCoveragePublication(AB_BC, readiness, { startupMs: 0 });
    const view = publishedCoverageView(publication);
    expect(view.id).toBe('');
    expect(view.displayName).toBe('');
    expect(view.contains({ latitude: 51.05, longitude: -114.07 })).toBe(false);
    expect(view.areaForCoordinate({ latitude: 51.05, longitude: -114.07 })).toBeUndefined();
    expect(view.areas).toEqual([]);
    await publication.start();
    await publication.refresh();
    expect(view.id).toBe(AB_BC.id);
    expect(view.displayName).toBe(AB_BC.displayName);
    expect(view.areas).toEqual(AB_BC.areas);
    publication.close();
  });
});
