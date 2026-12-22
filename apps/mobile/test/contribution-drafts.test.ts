import AsyncStorage from '@react-native-async-storage/async-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(),
    setItem: vi.fn(),
  },
}));

import {
  type ContributionDraft,
  contributionSubmission,
  createContributionDraft,
  loadContributionDrafts,
  normalizeContributionDrafts,
  subscribeContributionDrafts,
  updateContributionDrafts,
} from '../src/features/map/contribution-drafts.js';

const STORAGE_KEY = 'navoss.contribution-drafts.v1';
const cafe = createContributionDraft(
  'missing-place',
  'Add the new cafe',
  undefined,
  new Date('2026-04-24T16:00:00.000Z'),
);
const hours = createContributionDraft(
  'place-correction',
  'Correct the cafe hours',
  undefined,
  new Date('2026-04-24T16:01:00.000Z'),
);

/** Device storage holding `drafts`, answering each call a moment later. */
function storeDrafts(drafts: ContributionDraft[]) {
  const stored = new Map([[STORAGE_KEY, JSON.stringify(drafts)]]);
  vi.mocked(AsyncStorage.getItem).mockImplementation(async (key) => stored.get(key) ?? null);
  vi.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
    stored.set(key, value);
  });
}

describe('local contribution drafts', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('creates a bounded private draft', () => {
    const draft = createContributionDraft(
      'route-issue',
      '  Turn instruction sends drivers into a closed lane.  ',
      '  17 Avenue SW  ',
      new Date('2026-04-24T16:00:00.000Z'),
    );

    expect(draft).toMatchObject({
      createdAt: '2026-04-24T16:00:00.000Z',
      description: 'Turn instruction sends drivers into a closed lane.',
      location: '17 Avenue SW',
      type: 'route-issue',
    });
  });

  it('rejects malformed stored records', () => {
    expect(
      normalizeContributionDrafts([
        {
          createdAt: '2026-04-24T16:00:00.000Z',
          description: 'Missing cafe',
          id: 'valid',
          type: 'missing-place',
        },
        { createdAt: 'not-a-date', description: '', id: '', type: 'invented' },
      ]),
    ).toHaveLength(1);
  });

  it('loads and saves drafts only in local app storage', async () => {
    storeDrafts([cafe]);
    await expect(loadContributionDrafts()).resolves.toEqual([cafe]);
    await updateContributionDrafts((current) => [hours, ...current]);
    expect(vi.mocked(AsyncStorage.setItem).mock.calls).toEqual([
      [STORAGE_KEY, JSON.stringify([hours, cafe])],
    ]);
  });

  it('keeps a draft added while another one was being submitted', async () => {
    storeDrafts([cafe]);
    // A screen that has closed removes what it submitted; the reopened one adds a draft.
    const added = updateContributionDrafts((current) => [hours, ...current]);
    const removed = updateContributionDrafts((current) =>
      current.filter(({ id }) => id !== cafe.id),
    );
    const load = loadContributionDrafts();
    await Promise.all([added, removed]);
    await expect(load).resolves.toEqual([hours]);
  });

  it('tells an open screen what another change stored, until it closes', async () => {
    storeDrafts([cafe]);
    const listener = vi.fn();
    const unsubscribe = subscribeContributionDrafts(listener);
    await updateContributionDrafts(() => []);
    unsubscribe();
    await updateContributionDrafts(() => [hours]);
    expect(listener.mock.calls).toEqual([[[]]]);
  });

  it('never overwrites drafts it could not read, and carries on afterwards', async () => {
    storeDrafts([cafe]);
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('storage busy'));
    await expect(updateContributionDrafts(() => [hours])).rejects.toThrow('storage busy');
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    await expect(loadContributionDrafts()).resolves.toEqual([cafe]);
  });

  it('says so when a change could not be stored', async () => {
    storeDrafts([cafe]);
    vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk full'));
    const listener = vi.fn();
    const unsubscribe = subscribeContributionDrafts(listener);
    await expect(updateContributionDrafts(() => [])).rejects.toThrow('disk full');
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('contribution submission', () => {
  it('sends only what the privacy notice lists', () => {
    const draft = createContributionDraft(
      'route-issue',
      '  Turn restriction missing  ',
      ' Macleod Trail ',
      new Date('2026-11-12T18:00:00Z'),
    );
    const submission = contributionSubmission(draft);
    expect(Object.keys(submission).sort()).toEqual([
      'createdAt',
      'description',
      'draftId',
      'locationLabel',
      'type',
    ]);
    expect(submission).toMatchObject({
      createdAt: '2026-11-12T18:00:00.000Z',
      description: 'Turn restriction missing',
      draftId: draft.id,
      locationLabel: 'Macleod Trail',
      type: 'route-issue',
    });
  });

  it('omits the location label when the tester gave none', () => {
    const submission = contributionSubmission(createContributionDraft('missing-place', 'New cafe'));
    expect(submission).not.toHaveProperty('locationLabel');
  });
});
