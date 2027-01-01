import { describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';

import { createProblem } from '../src/problem.js';

describe('createProblem', () => {
  it('echoes the request id with the given status, code, title, and detail', () => {
    const request = { id: 'req-42' } as FastifyRequest;
    const problem = createProblem(request, 422, 'not_found', 'No route', 'Nowhere to go.');
    expect(problem).toEqual({
      code: 'not_found',
      detail: 'Nowhere to go.',
      requestId: 'req-42',
      status: 422,
      title: 'No route',
    });
  });
});
