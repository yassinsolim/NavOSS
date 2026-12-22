import {
  ProblemDetailsSchema,
  RouteResponseSchema,
  RouteResponseV2Schema,
  type RouteResponseV2,
} from '@navoss/contracts';
import type { FastifyInstance } from 'fastify';
import { isResponseSerializationError, serializerCompiler } from 'fastify-type-provider-zod';
import protobuf from 'protobufjs/light.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod/v4';

import { buildApp } from '../src/app.js';
import { createValhallaRouteProvider, type RouteProvider } from '../src/route-provider.js';
import { routeResponseSerializerCompiler } from '../src/route-response-serializer.js';
import { createFixtureSearchProvider } from '../src/search-provider.js';
import descriptor from '../src/valhalla-proto-3.8.2.json' with { type: 'json' };
import recorded from './fixtures/valhalla/calgary-deerfoot-glenmore-local382.json' with { type: 'json' };
import legacy from './fixtures/valhalla/calgary-legacy-osrm.json' with { type: 'json' };

const ApiType = protobuf.Root.fromJSON(descriptor.schema).lookupType('valhalla.Api');
const recordedBytes = ApiType.encode(
  ApiType.fromObject(recorded.response),
).finish() as Uint8Array<ArrayBuffer>;

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function appWith(routeProvider: RouteProvider): Promise<FastifyInstance> {
  const app = await buildApp({ routeProvider, searchProvider: createFixtureSearchProvider() });
  apps.push(app);
  return app;
}

/** A recorded Calgary route, as the service answers it. */
async function recordedRoute(version: 'v1' | 'v2'): Promise<RouteResponseV2> {
  const app = await appWith(
    createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation: (_input, init) =>
        Promise.resolve(
          new Response(
            typeof init?.body === 'string' ? JSON.stringify(legacy.response) : recordedBytes,
          ),
        ),
    }),
  );
  const response = await app.inject({
    method: 'POST',
    payload: recorded.request,
    url: `/${version}/routes`,
  });
  expect(response.statusCode).toBe(200);
  return response.json<RouteResponseV2>();
}

function serializers(schema: z.ZodType) {
  const route = { method: 'POST', url: '/v2/routes' };
  return {
    fast: routeResponseSerializerCompiler({ ...route, schema }),
    reference: serializerCompiler({ ...route, schema }),
  };
}

describe('route response serializer', () => {
  it.each([
    ['v1', RouteResponseSchema],
    ['v2', RouteResponseV2Schema],
  ] as const)('writes the same %s bytes as the type provider', async (version, schema) => {
    const body = await recordedRoute(version);
    const { fast, reference } = serializers(schema);
    expect(fast(body)).toBe(reference(body));
    expect(JSON.parse(fast(body))).toEqual(body);
  });

  it('writes the same problem bytes as the type provider', () => {
    const problem = {
      code: 'service_unavailable',
      detail: 'Routing is unavailable.',
      requestId: 'request-1',
      status: 503,
      title: 'Routing unavailable',
    };
    const { fast, reference } = serializers(ProblemDetailsSchema);
    expect(fast(problem)).toBe(reference(problem));
  });

  it('refuses what the type provider refuses, with the same issues', async () => {
    const body = await recordedRoute('v2');
    const [route] = body.routes;
    if (route === undefined) throw new Error('The recorded response has no route.');
    const { fast, reference } = serializers(RouteResponseV2Schema);
    const failure = (serialize: (data: unknown) => unknown, data: unknown) => {
      try {
        serialize(data);
      } catch (error: unknown) {
        if (isResponseSerializationError(error)) return error;
        throw error;
      }
      throw new Error('The broken response was accepted.');
    };
    for (const broken of [
      { ...body, routes: [] },
      { ...body, unexpected: true },
      { ...body, routes: [{ ...route, geometry: [[-114, 95], ...route.geometry.slice(1)] }] },
      {
        ...body,
        routes: [
          {
            ...route,
            geometry: [
              [-114, Number.NaN],
              [-114, 51],
            ],
          },
        ],
      },
      // Caught by the contract's own refinement, not by a field's type.
      { ...body, routes: [{ ...route, speedLimitsKph: [50] }] },
    ]) {
      const expected = failure(reference, broken);
      const actual = failure(fast, broken);
      expect(actual.cause.issues).toEqual(expected.cause.issues);
      expect(actual.message).toBe(expected.message);
      expect(actual.code).toBe(expected.code);
      expect(actual.statusCode).toBe(expected.statusCode);
    }
  });

  it('answers a route that breaks the contract with a problem, not the route', async () => {
    const app = await appWith({ getRoutes: () => Promise.resolve([]) });
    const response = await app.inject({
      method: 'POST',
      payload: recorded.request,
      url: '/v2/routes',
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({
      code: 'internal_error',
      detail: 'The service could not produce a valid response.',
    });
  });
});
