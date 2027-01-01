import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The hook module reaches Expo through its own imports (`expo`, `expo-location`), whose dev
// machinery needs a `__DEV__` global only Metro defines; the test runs the hook with plain
// objects, so both packages are mocked and the native module comes from the hook under test.
vi.mock('expo', () => ({ NativeModule: {}, requireNativeModule: () => ({}) }));
vi.mock('expo-location', () => ({ LocationObject: {} }));
vi.mock('../modules/navoss-navigation/index.js', () => ({ default: {} }));

import type { NativeNavigationSnapshot } from '../src/features/navigation/native-navigation.js';
import { UNAVAILABLE_SNAPSHOT } from '../src/features/navigation/native-navigation.js';
import { useSafetyCameraAlert } from '../src/features/navigation/use-safety-camera-alert.js';
import { runHook } from './hook-runner.js';

vi.mock('react', async () => (await import('./hook-runner.js')).react);

/** A tracking snapshot the core sent, with an optional camera to warn about. */
const withAlert = (sequence: number, location: string): NativeNavigationSnapshot => ({
  ...UNAVAILABLE_SNAPSHOT,
  phase: 'tracking',
  safetyCameraAlert: {
    cameraId: 'camera-1',
    distanceAheadMeters: 450,
    location,
    sequence,
  },
});

describe('useSafetyCameraAlert', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the alert for six seconds and counts it once, whatever repeats in the snapshot', () => {
    const subject = runHook(
      (snapshot: NativeNavigationSnapshot | undefined) => useSafetyCameraAlert(snapshot),
      withAlert(1, 'Highway 97 at 16 Avenue'),
    );
    expect(subject.result().alert).toMatchObject({
      camera: { location: 'Highway 97 at 16 Avenue' },
      distanceAheadMeters: 450,
    });
    expect(subject.result().announcementCount).toBe(1);

    // The same camera keeps coming in fresh snapshots; the banner must not restart its clock.
    vi.advanceTimersByTime(4_000);
    subject.render(withAlert(1, 'Highway 97 at 16 Avenue'));
    subject.render(withAlert(1, 'Highway 97 at 16 Avenue'));
    expect(subject.result().announcementCount).toBe(1);

    vi.advanceTimersByTime(2_000);
    expect(subject.result().alert).toBeUndefined();
    expect(subject.result().announcementCount).toBe(1);
  });

  it('replaces the banner and clears the clock when the core issues a new alert', () => {
    const subject = runHook(
      (snapshot: NativeNavigationSnapshot | undefined) => useSafetyCameraAlert(snapshot),
      withAlert(1, 'First camera'),
    );
    vi.advanceTimersByTime(5_000);
    subject.render(withAlert(2, 'Second camera'));
    expect(subject.result().alert?.camera.location).toBe('Second camera');
    expect(subject.result().announcementCount).toBe(2);
    // The second alert started its own six seconds: five of the first stay on the clock.
    vi.advanceTimersByTime(6_000);
    expect(subject.result().alert).toBeUndefined();
  });

  it('clears the banner on arrival without waiting for the timeout', () => {
    const subject = runHook(
      (snapshot: NativeNavigationSnapshot | undefined) => useSafetyCameraAlert(snapshot),
      withAlert(1, 'Camera before the exit'),
    );
    vi.advanceTimersByTime(2_000);
    subject.render({ ...UNAVAILABLE_SNAPSHOT, phase: 'arrived' });
    expect(subject.result().alert).toBeUndefined();
    expect(subject.result().announcementCount).toBe(1);
  });

  it('forgets everything on reset, ready for the next trip', () => {
    const subject = runHook(
      (snapshot: NativeNavigationSnapshot | undefined) => useSafetyCameraAlert(snapshot),
      withAlert(1, 'Camera at the start'),
    );
    subject.result().reset();
    expect(subject.result().alert).toBeUndefined();
    expect(subject.result().announcementCount).toBe(0);
    // The next trip announces under a new sequence: the count starts from zero again.
    subject.render(withAlert(2, 'Camera on the next trip'));
    expect(subject.result().alert?.camera.location).toBe('Camera on the next trip');
    expect(subject.result().announcementCount).toBe(1);
  });
});
