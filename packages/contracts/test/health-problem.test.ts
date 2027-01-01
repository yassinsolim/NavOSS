// Unit coverage for src/health.ts and src/problem.ts, which no other test file covers directly:
// the schemas must accept what the API answers and reject what it must never answer.
import { describe, expect, it } from 'vitest';

import {
  HealthResponseSchema,
  ReadinessCheckSchema,
  ReadinessResponseSchema,
} from '../src/health.js';
import { ProblemCodeSchema, ProblemDetailsSchema } from '../src/problem.js';

const ready = (check: string, status: 'ready' | 'not_ready' = 'ready') => ({
  detail: `${check} answers`,
  status,
});

describe('health response', () => {
  it('accepts a healthy answer and rejects unknown fields, wrong service, or a bad version', () => {
    const body = {
      service: 'navoss-api',
      status: 'ok',
      timestamp: '2027-01-01T12:00:00Z',
      version: '1.2.3',
    };
    expect(HealthResponseSchema.safeParse(body).success).toBe(true);
    expect(
      HealthResponseSchema.safeParse({ ...body, extra: 1 }).success,
      'strict: an unknown field must not slip through',
    ).toBe(false);
    expect(HealthResponseSchema.safeParse({ ...body, service: 'other-api' }).success).toBe(false);
    expect(HealthResponseSchema.safeParse({ ...body, version: '1.2' }).success).toBe(false);
  });
});

describe('readiness response', () => {
  it('optional dependencies may be absent; searchFixtures is always reported', () => {
    const body = {
      checks: { searchFixtures: ready('search fixtures') },
      status: 'ready',
      timestamp: '2027-01-01T12:00:00Z',
    };
    expect(ReadinessResponseSchema.safeParse(body).success).toBe(true);
    expect(
      ReadinessResponseSchema.safeParse({ ...body, checks: {} }).success,
      'searchFixtures is required',
    ).toBe(false);
  });

  it('a not-ready dependency carries its reason in detail', () => {
    const body = {
      checks: {
        coverage: { detail: 'alberta is not answering', status: 'not_ready' },
        searchFixtures: ready('search fixtures'),
      },
      status: 'not_ready',
      timestamp: '2027-01-01T12:00:00Z',
    };
    expect(ReadinessResponseSchema.safeParse(body).success).toBe(true);
    expect(ReadinessCheckSchema.safeParse({ status: 'ready' }).success).toBe(false);
  });
});

describe('problem details', () => {
  it('the eight codes cover the API error surface and map to 4xx/5xx statuses', () => {
    expect(ProblemCodeSchema.options).toEqual([
      'invalid_request',
      'unauthorized',
      'forbidden',
      'not_found',
      'conflict',
      'rate_limited',
      'service_unavailable',
      'internal_error',
    ]);
    for (const code of ['invalid_request', 'not_found'] as const) {
      expect(
        ProblemDetailsSchema.safeParse({
          code,
          detail: 'why it failed',
          requestId: 'req-1',
          status: 418,
          title: 'Failed',
        }).success,
        'status accepts any 4xx',
      ).toBe(true);
    }
  });

  it('rejects non-4xx statuses, empty strings, unknown codes and unknown fields', () => {
    const body = {
      code: 'not_found',
      detail: 'no such place',
      requestId: 'req-1',
      status: 404,
      title: 'Not found',
    };
    expect(ProblemDetailsSchema.safeParse({ ...body, status: 399 }).success).toBe(false);
    expect(ProblemDetailsSchema.safeParse({ ...body, status: 600 }).success).toBe(false);
    expect(ProblemDetailsSchema.safeParse({ ...body, detail: '' }).success).toBe(false);
    expect(ProblemDetailsSchema.safeParse({ ...body, code: 'gone' }).success).toBe(false);
    expect(ProblemDetailsSchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
  });
});
