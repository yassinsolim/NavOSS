// Unit coverage for lib/device-copy.ts and theme/haptics.ts. The Expo bundler inlines
// EXPO_OS, so the test environment reads as the iOS build (android excluded, iPhone noun);
// expo-haptics and react-native are mocked before the imports (react-native's Flow source
// cannot be parsed, and haptics.ts guards on Platform.OS).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: { Light: 'light' },
  NotificationFeedbackType: { Error: 'error', Success: 'success', Warning: 'warning' },
  impactAsync: vi.fn(() => Promise.resolve(undefined)),
  notificationAsync: vi.fn(() => Promise.resolve(undefined)),
  selectionAsync: vi.fn(() => Promise.resolve(undefined)),
}));

import { DEVICE_NOUN, IS_ANDROID } from '../src/lib/device-copy';
import { haptics } from '../src/theme/haptics';

describe('device copy', () => {
  it('the test environment is the iOS build: an iPhone, not an android', () => {
    expect(IS_ANDROID).toBe(false);
    expect(DEVICE_NOUN).toBe('iPhone');
  });
});

describe('haptics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('each vocabulary call fires its expo-haptics effect exactly once', async () => {
    const expo = await import('expo-haptics');
    haptics.impact();
    haptics.success();
    haptics.warning();
    haptics.selection();
    haptics.error();
    expect(expo.impactAsync).toHaveBeenCalledTimes(1);
    expect(expo.selectionAsync).toHaveBeenCalledTimes(1);
    expect(expo.notificationAsync).toHaveBeenCalledTimes(3);
  });

  it('a device without a haptic engine never surfaces the failure', async () => {
    const expo = await import('expo-haptics');
    vi.mocked(expo.impactAsync).mockRejectedValue(new Error('no taptic engine'));
    vi.mocked(expo.notificationAsync).mockRejectedValue(new Error('no taptic engine'));
    vi.mocked(expo.selectionAsync).mockRejectedValue(new Error('no taptic engine'));
    expect(() => {
      haptics.impact();
    }).not.toThrow();
    expect(() => {
      haptics.selection();
    }).not.toThrow();
    expect(() => {
      haptics.success();
    }).not.toThrow();
    expect(() => {
      haptics.warning();
    }).not.toThrow();
    expect(() => {
      haptics.error();
    }).not.toThrow();
  });
});
