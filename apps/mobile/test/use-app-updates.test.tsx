import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

// The module reads the updater module (absent on iOS and web, so a null module is mocked),
// the app state, and storage. Expo's own dev machinery needs Metro's `__DEV__` global only
// Metro defines, so `expo` itself is mocked, as in the other hook tests.
vi.mock('expo', () => ({ NativeModule: {}, requireOptionalNativeModule: () => ({}) }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() },
}));
vi.mock('../../../modules/navoss-updater', () => ({
  NavOSSUpdater: null,
  // The real module is an Expo native module; `null` (absent module) is what iOS ships.
}));
vi.mock('../src/features/updates/update-feed.js', () => ({
  releasesUrl: () => 'https://example.com/releases.json',
}));
vi.mock('../src/features/updates/app-updates.js', () => ({
  createAppUpdates: () => undefined,
}));

import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  setUpdaterTripActive,
  useAppUpdatesState,
} from '../src/features/updates/use-app-updates.js';

describe('useAppUpdatesState without an updater (iOS and web)', () => {
  it('answers an undefined state: nothing to check and nothing to show', () => {
    expect(renderToStaticMarkup(createElement(() => String(useAppUpdatesState())))).toBe(
      'undefined',
    );
  });

  it('holds a trip active without an updater: no call, no crash', () => {
    expect(() => setUpdaterTripActive(true)).not.toThrow();
    setUpdaterTripActive(false);
  });
});

/** Proves the test above reads the store while React renders, not as a plain function call. */
describe('the same hook rendered with children', () => {
  it('renders the fallback state into the tree', () => {
    const Probe = ({ children }: { children?: ReactNode }) => (
      <>
        {String(useAppUpdatesState())}
        {children}
      </>
    );
    expect(renderToStaticMarkup(createElement(Fragment, null, createElement(Probe)))).toContain(
      'undefined',
    );
  });
});
