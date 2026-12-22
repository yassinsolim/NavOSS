import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'navoss.contribution-drafts.v1';
const MAX_DRAFTS = 25;
/** Reads and changes run one at a time, so each sees the result of the one before it. */
let lastOperation: Promise<unknown> = Promise.resolve();
const listeners = new Set<(drafts: ContributionDraft[]) => void>();

export const CONTRIBUTION_TYPES = [
  {
    icon: { android: 'add_location_alt', ios: 'mappin.and.ellipse' },
    id: 'missing-place',
    label: 'Missing place',
  },
  {
    icon: { android: 'edit_location_alt', ios: 'pencil.and.list.clipboard' },
    id: 'place-correction',
    label: 'Place correction',
  },
  {
    icon: { android: 'route', ios: 'arrow.triangle.branch' },
    id: 'route-issue',
    label: 'Route issue',
  },
  {
    icon: { android: 'road', ios: 'road.lanes' },
    id: 'road-change',
    label: 'Road change',
  },
] as const;

export type ContributionType = (typeof CONTRIBUTION_TYPES)[number]['id'];

export interface ContributionDraft {
  createdAt: string;
  description: string;
  id: string;
  location?: string;
  type: ContributionType;
}

function isContributionType(value: unknown): value is ContributionType {
  return CONTRIBUTION_TYPES.some((type) => type.id === value);
}

export function normalizeContributionDrafts(value: unknown): ContributionDraft[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .flatMap((item) => {
      const description = typeof item.description === 'string' ? item.description.trim() : '';
      const createdAt = typeof item.createdAt === 'string' ? item.createdAt : '';
      const id = typeof item.id === 'string' ? item.id : '';
      if (
        description.length === 0 ||
        description.length > 800 ||
        id.length === 0 ||
        !Number.isFinite(Date.parse(createdAt)) ||
        !isContributionType(item.type)
      ) {
        return [];
      }
      const location = typeof item.location === 'string' ? item.location.trim() : '';
      return [
        {
          createdAt,
          description,
          id,
          ...(location.length === 0 ? {} : { location: location.slice(0, 160) }),
          type: item.type,
        },
      ];
    })
    .slice(0, MAX_DRAFTS);
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = lastOperation.then(operation);
  lastOperation = result.catch(() => undefined);
  return result;
}

function parseDrafts(stored: string | null): ContributionDraft[] {
  if (stored === null) return [];
  try {
    return normalizeContributionDrafts(JSON.parse(stored));
  } catch {
    return [];
  }
}

export function loadContributionDrafts(): Promise<ContributionDraft[]> {
  return enqueue(async () => parseDrafts(await AsyncStorage.getItem(STORAGE_KEY))).catch(() => []);
}

/**
 * Changes the stored drafts, starting from what is stored rather than from what a screen last
 * read: a submission can finish after its screen has closed and another has added a draft.
 * Rejects, changing nothing, when storage cannot be read or written.
 */
export function updateContributionDrafts(
  update: (current: ContributionDraft[]) => ContributionDraft[],
): Promise<void> {
  return enqueue(async () => {
    const current = parseDrafts(await AsyncStorage.getItem(STORAGE_KEY));
    const next = normalizeContributionDrafts(update(current));
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    for (const listener of listeners) listener(next);
  });
}

/** Told the stored drafts after every change, whichever screen made it. Returns unsubscribe. */
export function subscribeContributionDrafts(
  listener: (drafts: ContributionDraft[]) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function createContributionDraft(
  type: ContributionType,
  description: string,
  location?: string,
  now: Date = new Date(),
): ContributionDraft {
  const createdAt = now.toISOString();
  const normalizedLocation = location?.trim();
  return {
    createdAt,
    description: description.trim().slice(0, 800),
    id: `${createdAt}:${Math.random().toString(36).slice(2, 10)}`,
    ...(normalizedLocation === undefined || normalizedLocation.length === 0
      ? {}
      : { location: normalizedLocation.slice(0, 160) }),
    type,
  };
}

export interface ContributionSubmission {
  createdAt: string;
  description: string;
  draftId: string;
  locationLabel?: string;
  type: ContributionType;
}

/**
 * What leaves the device when feedback is submitted: the type, the description, the optional
 * place or road label the tester typed, and the time. Nothing else is added here, so the
 * privacy notice on the Contribute screen stays true by construction.
 */
export function contributionSubmission(draft: ContributionDraft): ContributionSubmission {
  return {
    createdAt: draft.createdAt,
    description: draft.description,
    draftId: draft.id,
    ...(draft.location === undefined ? {} : { locationLabel: draft.location }),
    type: draft.type,
  };
}
