import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/v4';

import { networkBucket } from './community-trust.js';
import {
  createContributionRateLimiter,
  type ContributionRateLimiter,
} from './contribution-rate-limiter.js';
import { createProblem } from './problem.js';

const MINUTE_MS = 60 * 1_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Limits per source network (`networkBucket`: IPv4 /24, IPv6 /48), so rotating addresses inside
 * one allocation buys nothing. Carrier NAT puts many phones in one bucket: the search and route
 * defaults leave room for dozens of people typing or rerouting at once.
 */
export const DEFAULT_REQUEST_LIMITS = {
  contributionsPerNetworkPerHour: 20,
  /** All networks together. 31 such days stay below the 8,000 monthly grants, so no single burst
   * can use up a month. */
  googleGrantsPerDay: 250,
  googleGrantsPerNetworkPerDay: 80,
  /** `/v1/routes` and `/v2/routes` together. */
  routesConcurrentPerNetwork: 12,
  routesPerNetworkPerMinute: 240,
  searchesConcurrentPerNetwork: 16,
  searchesPerNetworkPerMinute: 300,
};

export type RequestLimitSettings = typeof DEFAULT_REQUEST_LIMITS;

const LimitSchema = z
  .string()
  .regex(/^[1-9]\d{0,6}$/, 'must be a whole number from 1 to 9999999')
  .transform(Number)
  .optional();

const RequestLimitEnvironmentSchema = z.object({
  CONTRIBUTIONS_PER_NETWORK_PER_HOUR: LimitSchema,
  GOOGLE_GRANTS_PER_DAY: LimitSchema,
  GOOGLE_GRANTS_PER_NETWORK_PER_DAY: LimitSchema,
  ROUTES_CONCURRENT_PER_NETWORK: LimitSchema,
  ROUTES_PER_NETWORK_PER_MINUTE: LimitSchema,
  SEARCHES_CONCURRENT_PER_NETWORK: LimitSchema,
  SEARCHES_PER_NETWORK_PER_MINUTE: LimitSchema,
});

/** Unset and blank mean the default; anything else that is not a positive integer throws. */
export function requestLimitsFromEnvironment(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): RequestLimitSettings {
  const parsed = RequestLimitEnvironmentSchema.parse(
    Object.fromEntries(
      Object.keys(RequestLimitEnvironmentSchema.shape).map((name) => {
        const value = environment[name]?.trim();
        return [name, value === '' ? undefined : value];
      }),
    ),
  );
  const defaults = DEFAULT_REQUEST_LIMITS;
  return {
    contributionsPerNetworkPerHour:
      parsed.CONTRIBUTIONS_PER_NETWORK_PER_HOUR ?? defaults.contributionsPerNetworkPerHour,
    googleGrantsPerDay: parsed.GOOGLE_GRANTS_PER_DAY ?? defaults.googleGrantsPerDay,
    googleGrantsPerNetworkPerDay:
      parsed.GOOGLE_GRANTS_PER_NETWORK_PER_DAY ?? defaults.googleGrantsPerNetworkPerDay,
    routesConcurrentPerNetwork:
      parsed.ROUTES_CONCURRENT_PER_NETWORK ?? defaults.routesConcurrentPerNetwork,
    routesPerNetworkPerMinute:
      parsed.ROUTES_PER_NETWORK_PER_MINUTE ?? defaults.routesPerNetworkPerMinute,
    searchesConcurrentPerNetwork:
      parsed.SEARCHES_CONCURRENT_PER_NETWORK ?? defaults.searchesConcurrentPerNetwork,
    searchesPerNetworkPerMinute:
      parsed.SEARCHES_PER_NETWORK_PER_MINUTE ?? defaults.searchesPerNetworkPerMinute,
  };
}

interface RateRule {
  detail: string;
  limiter: ContributionRateLimiter;
  retryAfterSeconds: number;
  title: string;
}

interface ConcurrencyRule {
  detail: string;
  inFlight: Map<string, number>;
  limit: number;
}

interface GuardedRoute {
  concurrency?: ConcurrencyRule;
  rate: RateRule;
}

/** Counts the request until its response ends or its connection closes; false when full. */
function enter(rule: ConcurrencyRule, bucket: string, reply: FastifyReply): boolean {
  const current = rule.inFlight.get(bucket) ?? 0;
  if (current >= rule.limit) return false;
  rule.inFlight.set(bucket, current + 1);
  // `close` follows both a finished response and a dropped connection, exactly once. Fastify's
  // `onResponse` does not run for a client that hung up after sending its body.
  reply.raw.once('close', () => {
    const remaining = (rule.inFlight.get(bucket) ?? 1) - 1;
    if (remaining === 0) rule.inFlight.delete(bucket);
    else rule.inFlight.set(bucket, remaining);
  });
  return true;
}

/**
 * Per-network limits for the public endpoints that spend search, routing, Google or moderation
 * capacity. The hooks sit on the root instance and match by route, so they also cover routes
 * registered before this call. State is in memory: it resets on restart and assumes the single API
 * process the deployment runs. Networks are kept as salted hashes, except in the concurrency count,
 * which holds the network itself while its requests run. Neither is logged.
 */
export function registerRequestLimits(
  app: FastifyInstance,
  options: { clock: () => number; settings: RequestLimitSettings },
): void {
  const { clock, settings } = options;
  // No limit across networks except for Google grants: elsewhere it would let a few networks lock
  // everyone out.
  const searchLimiter = createContributionRateLimiter({
    clock,
    globalLimit: Number.MAX_SAFE_INTEGER,
    sourceLimit: settings.searchesPerNetworkPerMinute,
    windowMs: MINUTE_MS,
  });
  const routeLimiter = createContributionRateLimiter({
    clock,
    globalLimit: Number.MAX_SAFE_INTEGER,
    sourceLimit: settings.routesPerNetworkPerMinute,
    windowMs: MINUTE_MS,
  });
  const googleGrantLimiter = createContributionRateLimiter({
    clock,
    globalLimit: settings.googleGrantsPerDay,
    sourceLimit: settings.googleGrantsPerNetworkPerDay,
    windowMs: DAY_MS,
  });
  const contributionLimiter = createContributionRateLimiter({
    clock,
    globalLimit: Number.MAX_SAFE_INTEGER,
    sourceLimit: settings.contributionsPerNetworkPerHour,
    windowMs: HOUR_MS,
  });
  app.addHook('onClose', () => {
    searchLimiter.close();
    routeLimiter.close();
    googleGrantLimiter.close();
    contributionLimiter.close();
  });

  const routes: GuardedRoute = {
    concurrency: {
      detail: 'Too many routes at once from this network. Try again in a moment.',
      inFlight: new Map(),
      limit: settings.routesConcurrentPerNetwork,
    },
    rate: {
      detail: 'Too many route requests from this network. Try again in a minute.',
      limiter: routeLimiter,
      retryAfterSeconds: 60,
      title: 'Routing rate limited',
    },
  };
  const beforeBody: Readonly<Record<string, GuardedRoute | undefined>> = {
    '/v1/google-place-query-grants': {
      rate: {
        detail: 'Google details are temporarily unavailable.',
        limiter: googleGrantLimiter,
        retryAfterSeconds: 3_600,
        title: 'Google details rate limited',
      },
    },
    '/v1/routes': routes,
    '/v1/search': {
      concurrency: {
        detail: 'Too many searches at once from this network. Try again in a moment.',
        inFlight: new Map(),
        limit: settings.searchesConcurrentPerNetwork,
      },
      rate: {
        detail: 'Too many searches from this network. Try again in a minute.',
        limiter: searchLimiter,
        retryAfterSeconds: 60,
        title: 'Search rate limited',
      },
    },
    '/v2/routes': routes,
  };
  const contributions: RateRule = {
    detail:
      'Too many feedback submissions from this network. Keep the local draft and try again later.',
    limiter: contributionLimiter,
    retryAfterSeconds: 3_600,
    title: 'Feedback submission rate limited',
  };

  const reject = (
    request: FastifyRequest,
    reply: FastifyReply,
    title: string,
    detail: string,
    retryAfterSeconds: number,
  ): void => {
    void reply
      .status(429)
      .header('retry-after', String(retryAfterSeconds))
      .type('application/problem+json')
      .send(createProblem(request, 429, 'rate_limited', title, detail));
  };

  app.addHook('onRequest', (request, reply, done) => {
    const guarded =
      request.method === 'POST' ? beforeBody[request.routeOptions.url ?? ''] : undefined;
    if (guarded === undefined) {
      done();
      return;
    }
    const { concurrency, rate } = guarded;
    const bucket = networkBucket(request.ip);
    if (!rate.limiter.consume(bucket)) {
      reject(request, reply, rate.title, rate.detail, rate.retryAfterSeconds);
      return;
    }
    if (concurrency !== undefined && !enter(concurrency, bucket, reply)) {
      reject(request, reply, rate.title, concurrency.detail, 1);
      return;
    }
    done();
  });

  // After validation, like the per-address limit in the handler: a rejected draft costs nothing.
  app.addHook('preHandler', (request, reply, done) => {
    if (
      request.method === 'POST' &&
      request.routeOptions.url === '/v1/contributions' &&
      !contributions.limiter.consume(networkBucket(request.ip))
    ) {
      reject(
        request,
        reply,
        contributions.title,
        contributions.detail,
        contributions.retryAfterSeconds,
      );
      return;
    }
    done();
  });
}
