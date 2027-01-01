import { afterEach, describe, expect, it, vi } from 'vitest';

// `use-host-status` and `use-simulated-drive` read the native module through `native-navigation`,
// whose own import of Expo needs Metro's `__DEV__`; the hooks run against plain test doubles.
vi.mock('expo', () => ({ NativeModule: {}, requireNativeModule: () => ({}) }));
vi.mock('expo-location', () => ({ LocationObject: {} }));
vi.mock('../modules/navoss-navigation/index.js', () => ({ default: {} }));

import type { NativeHostStatus } from '../modules/navoss-navigation';
import { useHostStatus } from '../src/features/navigation/use-host-status.js';
import { useSimulatedDrive } from '../src/features/navigation/use-simulated-drive.js';
import { runHook } from './hook-runner.js';

vi.mock('react', async () => (await import('./hook-runner.js')).react);

// The hook under test imports these from `./native-navigation`; the shared state lets one test
// control what each call sees.
let currentStatus = { speechAvailable: true, tripSaved: true };
let simulateDrive = false;
const listeners: ((value: never) => void)[] = [];
let removed = 0;

vi.mock('../src/features/navigation/native-navigation.js', () => ({
  getHostStatus: () => currentStatus,
  observeHostStatus: (listener: (status: NativeHostStatus) => void) => {
    listeners.push(listener as (value: never) => void);
    return {
      remove: () => {
        removed += 1;
      },
    };
  },
  isSimulatingDrive: () => simulateDrive,
  observeSimulatedDrive: (listener: (active: boolean) => void) => {
    listeners.push(listener as (value: never) => void);
    return {
      remove: () => {
        removed += 1;
      },
    };
  },
}));

afterEach(() => {
  listeners.length = 0;
  removed = 0;
  currentStatus = { speechAvailable: true, tripSaved: true };
  simulateDrive = false;
});

describe('useHostStatus', () => {
  it('starts from the current host status and follows native change events', () => {
    const subject = runHook(() => useHostStatus(), undefined);
    expect(subject.result()).toEqual({ speechAvailable: true, tripSaved: true });

    // The core reports that speech is gone while the trip is saved; the hook picks the event up.
    currentStatus = { speechAvailable: false, tripSaved: true };
    const [listener] = listeners as unknown as [(status: NativeHostStatus) => void][];
    (listener as unknown as (status: NativeHostStatus) => void)(currentStatus);
    subject.render(undefined);
    expect(subject.result()).toEqual({ speechAvailable: false, tripSaved: true });
  });

  it('re-reads the status at mount and unsubscribes when unmounting', () => {
    // The lazy initializer reads once; the mount effect subscribes and re-reads in the same
    // pass, so a status that changed before mounting is picked up without a native event.
    currentStatus = { speechAvailable: true, tripSaved: false };
    const subject = runHook(() => useHostStatus(), undefined);
    expect(subject.result()).toEqual({ speechAvailable: true, tripSaved: false });
    expect(listeners).toHaveLength(1);

    subject.unmount();
    expect(removed).toBe(1);
  });
});

describe('useSimulatedDrive', () => {
  it('reports whether a simulated drive is feeding the trip, live and after events', () => {
    const subject = runHook(() => useSimulatedDrive(), undefined);
    expect(subject.result()).toBe(false);

    simulateDrive = true;
    const [listener] = listeners as unknown as [(active: boolean) => void][];
    (listener as unknown as (active: boolean) => void)(true);
    subject.render(undefined);
    expect(subject.result()).toBe(true);
  });

  it('re-reads the simulator state at mount and unsubscribes when unmounting', () => {
    // Started before the screen mounted: the mount effect re-reads it in the same pass.
    simulateDrive = true;
    const subject = runHook(() => useSimulatedDrive(), undefined);
    expect(subject.result()).toBe(true);

    simulateDrive = false;
    subject.unmount();
    expect(removed).toBe(1);
  });
});
