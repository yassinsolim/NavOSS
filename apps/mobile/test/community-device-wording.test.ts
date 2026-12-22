import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as Community from '../src/features/community/community.js';

/** The device name is fixed when the module loads, as in a build for one platform. */
async function communityForPlatform(platform: 'android' | 'ios'): Promise<typeof Community> {
  vi.stubEnv('EXPO_OS', platform);
  vi.resetModules();
  return import('../src/features/community/community.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('community wording names the device in hand', () => {
  it('never calls an Android phone an iPhone', async () => {
    const community = await communityForPlatform('android');
    expect(community.resetIdentityRowDetail('live', false)).toBe(
      'This device has not shared anything',
    );
    expect(community.newDeviceTrafficSharing).toEqual({
      body: 'A newly registered device starts sharing the day after it registers.',
      title: 'New on this device',
    });
  });

  it('says iPhone on iOS', async () => {
    const community = await communityForPlatform('ios');
    expect(community.resetIdentityRowDetail('live', false)).toBe(
      'This iPhone has not shared anything',
    );
    expect(community.newDeviceTrafficSharing.title).toBe('New on this iPhone');
  });

  it('says what a reset deletes only when there is something to delete', async () => {
    const community = await communityForPlatform('ios');
    expect(community.resetIdentityRowDetail('live', true)).toBe(
      'Deletes your shared reports and answers from NavOSS',
    );
    expect(community.resetIdentityRowDetail('not-available', true)).toBe('Not available yet');
  });
});
