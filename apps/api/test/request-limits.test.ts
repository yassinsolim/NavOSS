import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp, type BuildAppOptions } from '../src/app.js';
import { DEFAULT_REQUEST_LIMITS, requestLimitsFromEnvironment } from '../src/request-limits.js';
import { RouteProviderError } from '../src/route-provider.js';

const START = Date.parse('2026-11-27T12:00:00Z');
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const apps: FastifyInstance[] = [];
let now = START;

beforeEach(() => {
  now = START;
});
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.unstubAllEnvs();
});

async function build(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = await buildApp({ clock: () => new Date(now), ...options });
  apps.push(app);
  return app;
}

function countingGrants() {
  const reserve = vi.fn(() =>
    Promise.resolve({
      granted: true,
      limit: 8_000,
      period: '2026-11',
      remaining: 7_999,
      resetsAt: '2026-12-01T00:00:00.000Z',
    }),
  );
  return { budget: { reserve }, reserve };
}

const routePayload = {
  alternatives: 0,
  destination: { latitude: 51.1308592, longitude: -114.010689 },
  origin: { latitude: 51.04427, longitude: -114.06309 },
};

type Sender = (address: string) => Promise<LightMyRequestResponse>;

const post =
  (app: FastifyInstance, url: string, payload?: object): Sender =>
  (address) =>
    app.inject({
      headers: { 'x-forwarded-for': address },
      method: 'POST',
      url,
      ...(payload === undefined ? {} : { payload }),
    });

function contribution(index: number) {
  return {
    createdAt: '2026-11-27T11:59:00.000Z',
    description: 'The entrance marker is on the wrong side.',
    draftId: `draft-${String(index)}`,
    type: 'place-correction',
  };
}

function expectLimited(response: LightMyRequestResponse, retryAfter: string): void {
  expect(response.statusCode).toBe(429);
  expect(response.headers['content-type']).toContain('application/problem+json');
  expect(response.headers['retry-after']).toBe(retryAfter);
  expect(response.json()).toMatchObject({ code: 'rate_limited', status: 429 });
}

describe('Google place query grants', () => {
  it('limits one network, however it rotates addresses, before the monthly budget is touched', async () => {
    vi.stubEnv('GOOGLE_GRANTS_PER_NETWORK_PER_DAY', '3');
    const { budget, reserve } = countingGrants();
    const send = post(
      await build({ googlePlaceQueryBudget: budget }),
      '/v1/google-place-query-grants',
    );

    for (const address of ['2001:db8:1::1', '2001:db8:1:ffff::2', '2001:0db8:0001:2::3']) {
      expect((await send(address)).statusCode).toBe(200);
    }
    expectLimited(await send('2001:db8:1:abcd::4'), '3600');
    expect(reserve).toHaveBeenCalledTimes(3);

    expect((await send('2001:db8:2::1')).statusCode).toBe(200);
    now += 24 * HOUR_MS;
    expect((await send('2001:db8:1::1')).statusCode).toBe(200);
  });

  it('stops all networks together at the daily cap and recovers the next day', async () => {
    vi.stubEnv('GOOGLE_GRANTS_PER_DAY', '4');
    const { budget, reserve } = countingGrants();
    const send = post(
      await build({ googlePlaceQueryBudget: budget }),
      '/v1/google-place-query-grants',
    );

    for (let network = 0; network < 4; network += 1) {
      expect((await send(`198.51.${String(network)}.1`)).statusCode).toBe(200);
    }
    expectLimited(await send('203.0.113.1'), '3600');
    expect(reserve).toHaveBeenCalledTimes(4);

    now += 24 * HOUR_MS;
    expect((await send('203.0.113.1')).statusCode).toBe(200);
  });

  it('cannot spend a whole month of grants at the default daily cap', () => {
    expect(DEFAULT_REQUEST_LIMITS.googleGrantsPerDay * 31).toBeLessThan(8_000);
  });
});

describe('search and routes', () => {
  it('limits searches per network for one minute and leaves other networks alone', async () => {
    vi.stubEnv('SEARCHES_PER_NETWORK_PER_MINUTE', '2');
    const send = post(await build(), '/v1/search', { q: 'Calgary Tower' });

    expect((await send('198.51.100.1')).statusCode).toBe(200);
    expect((await send('198.51.100.2')).statusCode).toBe(200);
    expectLimited(await send('198.51.100.3'), '60');
    expect((await send('198.51.101.1')).statusCode).toBe(200);

    now += MINUTE_MS;
    expect((await send('198.51.100.3')).statusCode).toBe(200);
  });

  it('counts v1 and v2 routes together, separately from searches', async () => {
    vi.stubEnv('ROUTES_PER_NETWORK_PER_MINUTE', '2');
    const getRoutes = vi.fn(() => Promise.reject(new RouteProviderError('unavailable')));
    const app = await build({ routeProvider: { getRoutes } });
    const v1 = post(app, '/v1/routes', routePayload);
    const v2 = post(app, '/v2/routes', routePayload);

    expect((await v1('198.51.100.1')).statusCode).toBe(503);
    expect((await v2('198.51.100.1')).statusCode).toBe(503);
    const calls = getRoutes.mock.calls.length;
    expectLimited(await v1('198.51.100.1'), '60');
    expectLimited(await v2('198.51.100.1'), '60');
    expect(getRoutes).toHaveBeenCalledTimes(calls);

    expect((await post(app, '/v1/search', { q: 'Tower' })('198.51.100.1')).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });

  it('caps concurrent routes per network and frees the slot when a response ends', async () => {
    vi.stubEnv('ROUTES_CONCURRENT_PER_NETWORK', '1');
    let fail: (() => void) | undefined;
    const getRoutes = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          fail = () => {
            reject(new RouteProviderError('unavailable'));
          };
        }),
    );
    const send = post(await build({ routeProvider: { getRoutes } }), '/v2/routes', routePayload);

    const first = send('198.51.100.1');
    await vi.waitFor(() => {
      expect(getRoutes).toHaveBeenCalledTimes(1);
    });
    expectLimited(await send('198.51.100.2'), '1');
    expect(getRoutes).toHaveBeenCalledTimes(1);

    fail?.();
    expect((await first).statusCode).toBe(503);
    const next = send('198.51.100.2');
    await vi.waitFor(() => {
      expect(getRoutes).toHaveBeenCalledTimes(2);
    });
    fail?.();
    expect((await next).statusCode).toBe(503);
  });

  it('frees the slot of a client that hangs up while its route is calculated', async () => {
    vi.stubEnv('ROUTES_CONCURRENT_PER_NETWORK', '1');
    const getRoutes = vi
      .fn<() => Promise<never>>()
      .mockImplementationOnce(() => new Promise<never>(() => undefined))
      .mockImplementation(() => Promise.reject(new RouteProviderError('unavailable')));
    const app = await build({ routeProvider: { getRoutes } });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;

    const abandoned = httpRequest({
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
      host: '127.0.0.1',
      method: 'POST',
      path: '/v2/routes',
      port,
    });
    const hungUp = once(abandoned, 'error');
    abandoned.end(JSON.stringify(routePayload));
    await vi.waitFor(() => {
      expect(getRoutes).toHaveBeenCalledTimes(1);
    });
    const send = post(app, '/v2/routes', routePayload);
    expectLimited(await send('198.51.100.1'), '1');

    abandoned.destroy(new Error('client hung up'));
    await hungUp;
    await vi.waitFor(async () => {
      expect((await send('198.51.100.1')).statusCode).toBe(503);
    });
  });
});

describe('beta contributions', () => {
  it('limits an IPv6 network that rotates addresses and ignores invalid drafts', async () => {
    vi.stubEnv('CONTRIBUTIONS_PER_NETWORK_PER_HOUR', '2');
    const app = await build();
    const submit = (index: number, address: string) =>
      post(app, '/v1/contributions', contribution(index))(address);

    expect((await post(app, '/v1/contributions', {})('2001:db8:1::9')).statusCode).toBe(400);
    expect((await submit(1, '2001:db8:1::1')).statusCode).toBe(202);
    expect((await submit(2, '2001:db8:1:1::1')).statusCode).toBe(202);
    expectLimited(await submit(3, '2001:db8:1:2::1'), '3600');
    expect((await submit(4, '2001:db8:2::1')).statusCode).toBe(202);

    now += HOUR_MS;
    expect((await submit(5, '2001:db8:1:2::1')).statusCode).toBe(202);
  });
});

describe('settings', () => {
  it('uses the defaults for unset and blank values and overrides one at a time', () => {
    expect(requestLimitsFromEnvironment({})).toEqual(DEFAULT_REQUEST_LIMITS);
    expect(
      requestLimitsFromEnvironment({
        GOOGLE_GRANTS_PER_DAY: ' ',
        ROUTES_PER_NETWORK_PER_MINUTE: '90',
      }),
    ).toEqual({ ...DEFAULT_REQUEST_LIMITS, routesPerNetworkPerMinute: 90 });
  });

  it.each(['0', '-1', '1.5', 'off', '1e3'])(
    'refuses to start with a limit of %s',
    async (value) => {
      vi.stubEnv('SEARCHES_PER_NETWORK_PER_MINUTE', value);
      await expect(buildApp()).rejects.toThrow('must be a whole number');
    },
  );
});
