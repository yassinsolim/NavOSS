// Hosting rules derived from published manifests. Plain Node runs it (type stripping):
//   node infra/offline/hosting.mts waf-expression MANIFEST [MANIFEST…]   prints the WAF expression
//   node infra/offline/hosting.mts waf-rule MANIFEST [MANIFEST…]         prints the rule JSON body
//   node infra/offline/hosting.mts waf-rules MANIFEST [MANIFEST…]        prints one or more rules
//   node infra/offline/hosting.mts cache-check MANIFEST                  exit 1 if a file is too big
// Pass the old and the new manifest together while both releases are served (grace period).
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/**
 * Cloudflare's largest cacheable object on Free/Pro/Business ("512 MB"). Measured 2026-11-15: the
 * 524,743,452-byte all-Alberta maps file is served from cache, so the limit is 512 MiB.
 */
export const CACHE_LIMIT_BYTES = 512 * 1024 * 1024;

/**
 * Cloudflare's longest rule expression, in characters
 * (https://developers.cloudflare.com/ruleset-engine/rules-language/expressions/).
 */
export const WAF_EXPRESSION_LIMIT = 4096;

export const WAF_RULE_DESCRIPTION =
  'navoss-offline: only published files, GET, no query, no cache-key headers';

/**
 * Request headers that Cloudflare's default cache key includes
 * (https://developers.cloudflare.com/cache/how-to/cache-keys/): Origin, the method-override
 * headers, and the host and URL-rewrite headers. A unique value of any of them was a cache miss
 * every time (one R2 read each); measured 2026-11-15.
 */
export const CACHE_KEY_HEADERS = [
  'origin',
  'x-http-method-override',
  'x-http-method',
  'x-method-override',
  'x-forwarded-host',
  'x-host',
  'x-forwarded-scheme',
  'x-original-url',
  'x-rewrite-url',
  'forwarded',
] as const;

interface ManifestLike {
  regions: { artifacts: Record<string, { url: string; byteSize: number }> }[];
}

function asManifest(value: unknown): ManifestLike {
  const regions =
    typeof value === 'object' && value !== null && 'regions' in value ? value.regions : undefined;
  if (!Array.isArray(regions) || regions.length === 0) throw new Error('Manifest has no regions');
  for (const region of regions) {
    const artifacts =
      typeof region === 'object' && region !== null && 'artifacts' in region
        ? region.artifacts
        : undefined;
    if (typeof artifacts !== 'object' || artifacts === null)
      throw new Error('Region has no artifacts');
    for (const artifact of Object.values<unknown>(artifacts)) {
      if (
        typeof artifact !== 'object' ||
        artifact === null ||
        !('url' in artifact) ||
        typeof artifact.url !== 'string' ||
        !('byteSize' in artifact) ||
        typeof artifact.byteSize !== 'number'
      )
        throw new Error('Artifact without url and byteSize');
    }
  }
  return value as ManifestLike; // every member read below was checked above
}

/** Every artifact in manifest order (regions, then maps/routing/search/resources), once each. */
export function artifactsOf(manifests: unknown[]): { url: URL; byteSize: number }[] {
  const seen = new Map<string, { url: URL; byteSize: number }>();
  for (const manifest of manifests.map(asManifest)) {
    for (const region of manifest.regions) {
      for (const artifact of Object.values(region.artifacts)) {
        if (!seen.has(artifact.url))
          seen.set(artifact.url, { url: new URL(artifact.url), byteSize: artifact.byteSize });
      }
    }
  }
  return [...seen.values()];
}

/**
 * The zone's WAF custom rule expression: on the download host, block everything except GET without
 * a query string or cache-key header for exactly the published artifact paths. Unknown paths,
 * scanners, cache-busting query strings and headers, and HEAD (which Cloudflare never answers from
 * cache) then never reach R2.
 */
export function wafExpression(manifests: unknown[]): string {
  const { host, paths } = publishedPaths(manifests);
  const expression = `(http.host eq "${host}" and (not http.request.uri.path in {${quoted(paths)}} or ${NOT_PLAIN_GET}))`;
  if (expression.length > WAF_EXPRESSION_LIMIT)
    throw new Error(
      `The rule needs ${expression.length} characters and Cloudflare allows ${WAF_EXPRESSION_LIMIT}: use waf-rules`,
    );
  return expression;
}

const quoted = (values: readonly string[]) => values.map((value) => `"${value}"`).join(' ');

const NOT_PLAIN_GET =
  'http.request.uri.query ne "" or http.request.method ne "GET" or ' +
  `any(http.request.headers.names[*] in {${quoted(CACHE_KEY_HEADERS)}})`;

function publishedPaths(manifests: unknown[]): { host: string; paths: string[] } {
  const artifacts = artifactsOf(manifests);
  const hosts = new Set(artifacts.map(({ url }) => url.host));
  if (hosts.size !== 1)
    throw new Error(`Artifacts must share one host, found ${[...hosts].join(', ')}`);
  for (const { url } of artifacts) {
    if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password)
      throw new Error(`Artifact URL must be plain HTTPS: ${url.href}`);
    // Keys are content-addressed release paths; anything else must not reach a rule expression.
    if (!/^\/[A-Za-z0-9._/-]+$/.test(url.pathname))
      throw new Error(`Unexpected path ${url.pathname}`);
  }
  return { host: [...hosts][0]!, paths: artifacts.map(({ url }) => url.pathname) };
}

/** Rules API body for the zone's `http_request_firewall_custom` phase. */
export function wafRule(manifests: unknown[]) {
  return {
    description: WAF_RULE_DESCRIPTION,
    expression: wafExpression(manifests),
    action: 'block',
    enabled: true,
  };
}

/**
 * The same allowlist when one expression cannot hold every path: one rule for the request itself
 * and for unknown file names, then one per published file name with the paths of that name. A
 * request passes only when no rule blocks it, so together they allow exactly the published paths.
 */
export function wafRules(manifests: unknown[]) {
  const { host, paths } = publishedPaths(manifests);
  const single = `(http.host eq "${host}" and (not http.request.uri.path in {${quoted(paths)}} or ${NOT_PLAIN_GET}))`;
  if (single.length <= WAF_EXPRESSION_LIMIT) return [wafRule(manifests)];
  const names = [...new Set(paths.map((path) => path.slice(path.lastIndexOf('/'))))].sort();
  const rules = [
    {
      name: 'file names, GET, no query, no cache-key headers',
      expression: `(http.host eq "${host}" and (not (${names
        .map((name) => `ends_with(http.request.uri.path, "${name}")`)
        .join(' or ')}) or ${NOT_PLAIN_GET}))`,
    },
    ...names.map((name) => ({
      name: `published ${name.slice(1)}`,
      expression: `(http.host eq "${host}" and ends_with(http.request.uri.path, "${name}") and not http.request.uri.path in {${quoted(
        paths.filter((path) => path.endsWith(name)),
      )}})`,
    })),
  ];
  const tooLong = rules.find(({ expression }) => expression.length > WAF_EXPRESSION_LIMIT);
  if (tooLong)
    throw new Error(
      `The rule for ${tooLong.name} needs ${tooLong.expression.length} characters and Cloudflare allows ${WAF_EXPRESSION_LIMIT}: publish fewer packs at once`,
    );
  return rules.map(({ name, expression }) => ({
    description: `navoss-offline: ${name}`,
    expression,
    action: 'block',
    enabled: true,
  }));
}

/** Artifacts too large for the CDN cache: every download of them would reach R2. */
export function oversizedArtifacts(manifests: unknown[]): { url: string; byteSize: number }[] {
  return artifactsOf(manifests)
    .filter(({ byteSize }) => byteSize > CACHE_LIMIT_BYTES)
    .map(({ url, byteSize }) => ({ url: url.href, byteSize }));
}

export async function main(args: string[]): Promise<number> {
  const [command, ...paths] = args;
  if (
    !command ||
    paths.length === 0 ||
    !['waf-expression', 'waf-rule', 'waf-rules', 'cache-check'].includes(command)
  ) {
    console.error(
      'Usage: node infra/offline/hosting.mts waf-expression|waf-rule|waf-rules|cache-check MANIFEST…',
    );
    return 2;
  }
  const manifests: unknown[] = await Promise.all(
    paths.map(async (path) => JSON.parse(await readFile(path, 'utf8'))),
  );
  if (command === 'waf-expression') console.log(wafExpression(manifests));
  else if (command === 'waf-rule') console.log(JSON.stringify(wafRule(manifests), null, 2));
  else if (command === 'waf-rules') console.log(JSON.stringify(wafRules(manifests), null, 2));
  else {
    const oversized = oversizedArtifacts(manifests);
    for (const { url, byteSize } of oversized)
      console.error(
        `WARNING: ${url} is ${byteSize} bytes, above the ${CACHE_LIMIT_BYTES}-byte cache limit; every download reaches R2`,
      );
    if (oversized.length > 0) return 1;
    console.log(`Every artifact fits the CDN cache (at most ${CACHE_LIMIT_BYTES} bytes)`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : 'Hosting helper failed');
      process.exitCode = 2;
    },
  );
}
