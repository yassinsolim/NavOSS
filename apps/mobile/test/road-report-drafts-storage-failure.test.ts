import AsyncStorage from '@react-native-async-storage/async-storage';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn() },
}));

import { loadRoadReportDrafts } from '../src/features/map/road-report-drafts.js';

describe('loading road report drafts', () => {
  it('rejects when storage cannot be read, so callers do not write an empty list back', async () => {
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('database is locked'));
    await expect(loadRoadReportDrafts()).rejects.toThrow('database is locked');
  });

  it('starts empty when nothing, or nothing readable, is stored', async () => {
    vi.mocked(AsyncStorage.getItem).mockResolvedValueOnce(null);
    await expect(loadRoadReportDrafts()).resolves.toEqual([]);
    vi.mocked(AsyncStorage.getItem).mockResolvedValueOnce('[{"id":');
    await expect(loadRoadReportDrafts()).resolves.toEqual([]);
  });
});
