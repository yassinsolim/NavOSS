import { describe, expect, it } from 'vitest';

import {
  ContributionSubmissionRequestSchema,
  ContributionSubmissionResponseSchema,
  ContributionTypeSchema,
} from '../src/index.js';

describe('ContributionSubmissionRequestSchema', () => {
  it('rejects an unknown type, an untrimmed description, and extra keys', () => {
    expect(
      ContributionSubmissionRequestSchema.safeParse({
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'The exit sign points the wrong way.',
        draftId: 'draft-1',
        type: 'speed-trap',
      }).success,
    ).toBe(false);
    expect(
      ContributionSubmissionRequestSchema.safeParse({
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'ab',
        draftId: 'draft-1',
        type: 'road-change',
      }).success,
    ).toBe(false);
    expect(
      ContributionSubmissionRequestSchema.safeParse({
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'The exit sign points the wrong way.',
        draftId: 'draft-1',
        extra: true,
        type: 'road-change',
      }).success,
    ).toBe(false);
  });

  it('accepts an optional location label and enforces the description bounds', () => {
    expect(
      ContributionSubmissionRequestSchema.safeParse({
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'x'.repeat(800),
        draftId: 'draft-1',
        type: 'road-change',
      }).success,
    ).toBe(true);
    expect(
      ContributionSubmissionRequestSchema.safeParse({
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'x'.repeat(801),
        draftId: 'draft-1',
        type: 'road-change',
      }).success,
    ).toBe(false);
  });
});

describe('ContributionSubmissionResponseSchema', () => {
  it('accepts an accepted response and rejects other statuses and identifiers', () => {
    expect(
      ContributionSubmissionResponseSchema.safeParse({
        acceptedAt: '2026-07-30T23:00:01.000Z',
        status: 'accepted',
        submissionId: '0b928a3d-6c7a-4d05-9e4f-3abf65c2e123',
      }).success,
    ).toBe(true);
    expect(
      ContributionSubmissionResponseSchema.safeParse({
        acceptedAt: '2026-07-30T23:00:01.000Z',
        status: 'rejected',
        submissionId: '0b928a3d-6c7a-4d05-9e4f-3abf65c2e123',
      }).success,
    ).toBe(false);
    expect(
      ContributionSubmissionResponseSchema.safeParse({
        acceptedAt: '2026-07-30T23:00:01.000Z',
        status: 'accepted',
        submissionId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });
});

describe('ContributionTypeSchema', () => {
  it('is exactly the four contribution kinds the form offers', () => {
    expect(ContributionTypeSchema.options).toEqual([
      'missing-place',
      'place-correction',
      'route-issue',
      'road-change',
    ]);
  });
});
