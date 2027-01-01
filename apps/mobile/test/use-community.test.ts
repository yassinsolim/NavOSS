import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `use-community` imports the whole native bridge; the bridge is mocked wholesale so nothing
// native loads. `community` (the copy helpers) stays real: turning the bridge's answers into
// readable notices is the contract under test.
vi.mock('expo', () => ({ NativeModule: {}, requireNativeModule: () => ({}) }));
vi.mock('expo-location', () => ({ LocationObject: {} }));
vi.mock('../modules/navoss-navigation/index.js', () => ({ default: {} }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import { useCommunity } from '@/features/community/use-community.js';
import type { NativeCommunityState } from '../modules/navoss-navigation';
import { runHook } from './hook-runner.js';

vi.mock('react', async () => (await import('./hook-runner.js')).react);

/** What the hook did through the bridge: subscribed, called, and with what. */
const calls = vi.hoisted(() => ({
  fetchReports: [] as { east: number; north: number; south: number; west: number }[],
  listener: undefined as ((state: NativeCommunityState) => void) | undefined,
  nativeState: undefined as NativeCommunityState | undefined,
  removed: 0,
  setSharesTrafficSpeeds: [] as boolean[],
  shareRoadReports: [] as boolean[],
  submit: [] as {
    confirmNearPrivatePlace?: boolean;
    heading?: number;
    latitude: number;
    longitude: number;
    type: string;
  }[],
  vote: [] as [string, 'not-present' | 'present'][],
  withdraw: [] as string[],
}));
const submitAnswer = vi.hoisted(() => ({
  error: '' as string | undefined,
  merged: false,
  ok: true as boolean,
}));
const voteAnswer = vi.hoisted(() => ({
  active: true,
  error: '' as string | undefined,
  ok: true as boolean,
}));

vi.mock('@/features/navigation/native-navigation', async () => {
  const types = await import('../modules/navoss-navigation/index.js');
  return {
    dismissStillThere: (reportId: string) => {
      calls.withdraw.push(reportId);
    },
    fetchCommunityReports: (bounds: {
      east: number;
      north: number;
      south: number;
      west: number;
    }) => {
      calls.fetchReports.push(bounds);
      return Promise.resolve({ ok: true as const, reports: [] });
    },
    getCommunityState: () => {
      // The store the hook asked about: the next test-provided state, or the plain one.
      const state = nextNativeState ?? nativeState();
      nextNativeState = undefined;
      calls.nativeState = state;
      return Promise.resolve(state as NativeCommunityState);
    },
    hasNativeCommunity: () => true,
    hasNativeCommunityTraffic: () => true,
    observeCommunityState: (listener: (state: NativeCommunityState) => void) => {
      calls.listener = listener;
      return {
        remove: () => {
          calls.removed += 1;
        },
      };
    },
    resetCommunityIdentity: () => Promise.resolve({ ok: true as const }),
    setShareRoadReports: (enabled: boolean) => {
      calls.shareRoadReports.push(enabled);
    },
    setShareTrafficSpeeds: (enabled: boolean) => {
      calls.setSharesTrafficSpeeds.push(enabled);
    },
    submitCommunityReport: (report: {
      confirmNearPrivatePlace?: boolean;
      heading?: number;
      latitude: number;
      longitude: number;
      type: string;
    }) => {
      calls.submit.push(report);
      return Promise.resolve(submitAnswer as { merged: boolean; ok: boolean } as never);
    },
    voteCommunityReport: (reportId: string, vote: 'not-present' | 'present') => {
      calls.vote.push([reportId, vote]);
      return Promise.resolve(voteAnswer as never);
    },
    withdrawCommunityReport: (reportId: string) => {
      calls.withdraw.push(reportId);
      return Promise.resolve({ ok: true as const });
    },
    ...(types as object),
  };
});

/** A native state with reports live and sharing on, the way a working setup reads. */
const nativeState = (over: Partial<NativeCommunityState> = {}): NativeCommunityState => ({
  canWrite: true,
  hasIdentity: true,
  preferences: {
    announcesRoadReports: true,
    sharesRoadReports: true,
    sharesTrafficSpeeds: true,
  },
  reports: [],
  reportsLive: true,
  trafficSharing: { state: 'sharing' },
  ...over,
});
/** The state the next `getCommunityState` call answers with; unset: the plain sharing state. */
let nextNativeState: NativeCommunityState | undefined;

beforeEach(() => {
  submitAnswer.ok = true;
  submitAnswer.merged = false;
  submitAnswer.error = undefined;
  voteAnswer.ok = true;
  voteAnswer.active = true;
  voteAnswer.error = undefined;
  calls.fetchReports.length = 0;
  calls.listener = undefined;
  calls.nativeState = undefined;
  calls.removed = 0;
  calls.setSharesTrafficSpeeds.length = 0;
  calls.shareRoadReports.length = 0;
  calls.submit.length = 0;
  calls.vote.length = 0;
  calls.withdraw.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCommunity', () => {
  it('asks the bridge for the state once mounted and reads it back through the observer', async () => {
    const subject = runHook(
      (state: NativeCommunityState | undefined) =>
        useCommunity({
          appActive: true,
          fetchBounds: undefined,
          serverLiveTraffic: true,
          showReports: true,
        }),
      nativeState(),
    );
    await vi.waitFor(() => {
      expect(calls.nativeState).toBeDefined();
    });
    expect(calls.listener).toBeTypeOf('function');
    // The native core pushes a fresh state: reports off, so nothing may be fetched later.
    calls.listener?.(nativeState({ reportsLive: false }));
    subject.render(nativeState({ reportsLive: false }));
    expect(subject.result().availability.reports).toBe('not-available');
    expect(subject.result().availability.reportSharing).toBe('not-available');
    expect(subject.result().reports).toEqual([]);
    subject.unmount();
    expect(calls.removed).toBe(1);
  });

  it('turns a share into a readable answer, and an own answer is never sent', async () => {
    const subject = runHook(
      (state: NativeCommunityState | undefined) =>
        useCommunity({
          appActive: true,
          fetchBounds: undefined,
          serverLiveTraffic: true,
          showReports: true,
        }),
      nativeState(),
    );
    await vi.waitFor(() => {
      expect(calls.nativeState).toBeDefined();
    });
    submitAnswer.ok = true;
    const shared = (await subject.result().submit(
      'pothole',
      { latitude: 51.04, longitude: -114.07 },
      {
        confirmNearPrivatePlace: false,
        heading: 350,
      },
    )) as { kind: string; notice: { title: string; tone: string } };
    expect(shared.kind).toBe('shared');
    expect(shared.notice.title).toBe('Shared with other drivers');
    expect(calls.submit[0]?.heading).toBe(350);

    submitAnswer.ok = false;
    submitAnswer.merged = true;
    submitAnswer.error = 'near-private-place';
    const confirmed = await subject.result().submit(
      'pothole',
      { latitude: 51.04, longitude: -114.07 },
      {
        confirmNearPrivatePlace: true,
        heading: undefined,
      },
    );
    expect(confirmed.kind).toBe('confirm-near-private-place');
    expect(calls.submit[1]?.confirmNearPrivatePlace).toBe(true);
    expect(calls.submit[1]?.heading).toBeUndefined();
  });

  it('wraps votes: the answer is read back as a notice, and the report is marked answered', async () => {
    const subject = runHook(
      (state: NativeCommunityState | undefined) =>
        useCommunity({
          appActive: true,
          fetchBounds: undefined,
          serverLiveTraffic: true,
          showReports: true,
        }),
      nativeState(),
    );
    await vi.waitFor(() => {
      expect(calls.nativeState).toBeDefined();
    });
    voteAnswer.ok = true;
    voteAnswer.active = true;
    const confirmed = await subject.result().vote('report-1', 'present', undefined);
    expect(confirmed.title).toBe('Thanks for confirming');
    expect(subject.result().answeredIds.has('report-1')).toBe(true);

    voteAnswer.ok = false;
    voteAnswer.error = 'too-far';
    const refused = await subject.result().vote('report-2', 'present', undefined);
    expect(refused.tone).toBe('warning');
    expect(subject.result().answeredIds.has('report-2')).toBe(false);
  });

  it('withdrawing and sharing settings go through the bridge, then read the state again', async () => {
    const subject = runHook(
      (state: NativeCommunityState | undefined) =>
        useCommunity({
          appActive: true,
          fetchBounds: undefined,
          serverLiveTraffic: true,
          showReports: true,
        }),
      nativeState(),
    );
    await vi.waitFor(() => {
      expect(calls.nativeState).toBeDefined();
    });
    await subject.result().withdraw('report-3');
    expect(calls.withdraw).toContain('report-3');
    subject.result().setShareRoadReports(true);
    expect(calls.shareRoadReports).toEqual([true]);
    subject.result().resetIdentity();
    expect(calls.removed).toBe(0);
  });

  it('withdraws the traffic-sharing consent natively when availability says it cannot go on', async () => {
    // `useCommunity` holds the state it reads from the bridge, not props: the bridge's answer
    // (unsupported, sharing wanted) arrives through `getCommunityState`, and the withdrawal
    // follows it on the next pass.
    nextNativeState = nativeState({
      trafficSharing: { reason: 'unsupported', state: 'unavailable' },
    });
    const subject = runHook(
      (state: NativeCommunityState | undefined) =>
        useCommunity({
          appActive: true,
          fetchBounds: undefined,
          serverLiveTraffic: true,
          showReports: true,
        }),
      undefined,
    );
    await vi.waitFor(() => {
      expect(calls.nativeState).toBeDefined();
    });
    // Flush the resolved state through the hook, then the withdrawal effect has seen it.
    subject.render(undefined);
    expect(calls.setSharesTrafficSpeeds).toEqual([false]);
    expect(subject.result().availability.trafficSharing).toBe('unsupported');
  });
});
