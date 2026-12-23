import { describe, expect, it } from 'vitest';

import { offlineConnectionMessage } from '../src/features/offline/offline-connection-message';

describe('the no-connection banner on Offline maps', () => {
  it('says downloaded regions are in use only when one is installed', () => {
    expect(offlineConnectionMessage([{}, { installedVersion: '2026.11.15' }])).toContain(
      'Downloaded regions are in use',
    );
  });

  it('says a connection is needed when regions are listed but none is installed', () => {
    for (const regions of [[], [{}]]) {
      const message = offlineConnectionMessage(regions);
      expect(message).not.toContain('in use');
      expect(message).toContain('need a connection');
    }
  });
});
