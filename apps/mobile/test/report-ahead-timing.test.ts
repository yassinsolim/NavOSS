import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useCommunityGuidance } from '../src/features/community/community-guidance.js';
import type { NativeNavigationSnapshot } from '../src/features/navigation/native-navigation.js';
import { runHook } from './hook-runner.js';

vi.mock('react', async () => (await import('./hook-runner.js')).react);
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
}));
vi.mock('react-native-reanimated', () => ({ default: {} }));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('@/features/community/community', () => ({
  communityReportLabel: () => '',
  communityReportSymbol: () => '',
  // The shipped rule: at least 300 m from the next maneuver.
  showsReportAhead: (meters: number | undefined) => meters === undefined || meters >= 300,
  showsStillThere: () => false,
}));
vi.mock('@/lib/use-stable-callback', () => ({
  useStableCallback: (callback: unknown) => callback,
}));
vi.mock('@/features/navigation/route-progress', () => ({ formatDistance: String }));
vi.mock('@/theme', () => ({
  elevation: {},
  guidanceColors: {},
  motion: { duration: {} },
  radius: {},
  space: {},
  touchTarget: {},
  typography: {},
}));
vi.mock('@/theme/tokens', () => ({ palette: {} }));
vi.mock('@/ui/pressable-scale', () => ({ PressableScale: () => null }));

function approach(distanceToManeuverMeters: number) {
  return {
    competingPrompt: false,
    distanceToManeuverMeters,
    onDismissStillThere: () => undefined,
    reportSharing: 'live' as const,
    sharesRoadReports: true,
    snapshot: {
      communityReportAlert: {
        distanceAheadMeters: 500,
        reportId: 'report-1',
        sequence: 1,
        type: 'crash',
      },
      phase: 'tracking',
    } as unknown as NativeNavigationSnapshot,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('shows a report raised near a turn once the turn is passed, then for eight seconds', () => {
  const guidance = runHook(useCommunityGuidance, approach(290));
  expect(guidance.result().reportAhead).toBeUndefined();
  // Twenty seconds to the turn, longer than the banner itself stays up.
  vi.advanceTimersByTime(20_000);
  guidance.render(approach(120));
  expect(guidance.result().reportAhead).toBeUndefined();

  guidance.render(approach(1_500));
  expect(guidance.result().reportAhead).toEqual({ distanceAheadMeters: 500, type: 'crash' });
  vi.advanceTimersByTime(7_000);
  expect(guidance.result().reportAhead).toBeDefined();
  vi.advanceTimersByTime(1_000);
  expect(guidance.result().reportAhead).toBeUndefined();
  guidance.unmount();
});
