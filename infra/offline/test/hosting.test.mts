import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CACHE_LIMIT_BYTES,
  oversizedArtifacts,
  WAF_EXPRESSION_LIMIT,
  wafExpression,
  wafRule,
  wafRules,
} from '../hosting.mts';

const HOST = 'https://navoss-offline.yassin.app';

function manifest(version: string, regions: string[], mapsBytes = 38_084_635) {
  return {
    regions: regions.map((id) => ({
      id,
      artifacts: {
        maps: { url: `${HOST}/${version}/regions/${id}/maps.pmtiles`, byteSize: mapsBytes },
        routing: { url: `${HOST}/${version}/regions/${id}/routing.tar`, byteSize: 99_164_160 },
        search: { url: `${HOST}/${version}/regions/${id}/search.sqlite`, byteSize: 147_111_936 },
        resources: { url: `${HOST}/${version}/resources.tar.gz`, byteSize: 61_597_437 },
      },
    })),
  };
}

const V1 = '2026-11-11-v1-798f5c442644';

// The rule live on yassin.app since 2026-11-15 (after HEAD and cache-key headers were closed),
// as applied by hand, independently of this helper.
const APPLIED =
  '(http.host eq "navoss-offline.yassin.app" and (not http.request.uri.path in {' +
  '"/2026-11-11-v1-798f5c442644/regions/alberta/maps.pmtiles" ' +
  '"/2026-11-11-v1-798f5c442644/regions/alberta/routing.tar" ' +
  '"/2026-11-11-v1-798f5c442644/regions/alberta/search.sqlite" ' +
  '"/2026-11-11-v1-798f5c442644/resources.tar.gz" ' +
  '"/2026-11-11-v1-798f5c442644/regions/calgary/maps.pmtiles" ' +
  '"/2026-11-11-v1-798f5c442644/regions/calgary/routing.tar" ' +
  '"/2026-11-11-v1-798f5c442644/regions/calgary/search.sqlite"} ' +
  'or http.request.uri.query ne "" or http.request.method ne "GET" or any(http.request.headers.names[*] in ' +
  '{"origin" "x-http-method-override" "x-http-method" "x-method-override" "x-forwarded-host" ' +
  '"x-host" "x-forwarded-scheme" "x-original-url" "x-rewrite-url" "forwarded"})))';

test('the expression for the published manifest is the rule applied to the zone', () => {
  assert.equal(wafExpression([manifest(V1, ['alberta', 'calgary'])]), APPLIED);
  assert.deepEqual(wafRule([manifest(V1, ['alberta', 'calgary'])]), {
    description: 'navoss-offline: only published files, GET, no query, no cache-key headers',
    expression: APPLIED,
    action: 'block',
    enabled: true,
  });
});

test('old and new manifests together allow both releases, each path once', () => {
  const expression = wafExpression([
    manifest(V1, ['calgary']),
    manifest('2026-12-01-v1-aaaaaaaaaaaa', ['calgary']),
  ]);
  for (const version of [V1, '2026-12-01-v1-aaaaaaaaaaaa'])
    assert.ok(expression.includes(`"/${version}/regions/calgary/maps.pmtiles"`));
  assert.equal(expression.split('resources.tar.gz').length - 1, 2);
});

interface HostedRequest {
  path: string;
  host?: string;
  method?: string;
  query?: string;
  headers?: string[];
}

/** Evaluates the subset of Cloudflare's rule language these rules use, as Cloudflare would. */
function blocks(expression: string, request: HostedRequest): boolean {
  const javascript = expression
    .replace(/http\.host eq ("[^"]*")/g, 'host === $1')
    .replace(/http\.request\.method ne ("[^"]*")/g, 'method !== $1')
    .replace(/http\.request\.uri\.query ne ("[^"]*")/g, 'query !== $1')
    .replace(
      /any\(http\.request\.headers\.names\[\*\] in \{([^}]*)\}\)/g,
      (_, names: string) => `headers.some((h) => [${names.replaceAll('" "', '","')}].includes(h))`,
    )
    .replace(
      /http\.request\.uri\.path in \{([^}]*)\}/g,
      (_, paths: string) => `[${paths.replaceAll('" "', '","')}].includes(path)`,
    )
    .replace(/ends_with\(http\.request\.uri\.path, ("[^"]*")\)/g, 'path.endsWith($1)')
    .replace(/\bnot /g, '!')
    .replace(/ and /g, ' && ')
    .replace(/ or /g, ' || ');
  assert.doesNotMatch(javascript, /http\.|ends_with/);
  const evaluate = new Function(
    'host',
    'path',
    'method',
    'query',
    'headers',
    `return ${javascript}`,
  );
  return evaluate(
    request.host ?? 'navoss-offline.yassin.app',
    request.path,
    request.method ?? 'GET',
    request.query ?? '',
    request.headers ?? [],
  ) as boolean;
}

test('a list that fits stays one rule; a longer one is split without allowing anything else', () => {
  const small = [manifest(V1, ['alberta', 'calgary'])];
  assert.deepEqual(wafRules(small), [wafRule(small)]);

  const ids = Array.from({ length: 40 }, (_, index) => `san-francisco-bay-area-${index}`);
  const large = [manifest(V1, ids)];
  assert.throws(() => wafExpression(large), /Cloudflare allows 4096: use waf-rules/);
  const rules = wafRules(large);
  // The free plan has five custom rules for the whole zone.
  assert.equal(rules.length, 5);
  assert.equal(new Set(rules.map(({ description }) => description)).size, rules.length);
  for (const { action, expression } of rules) {
    assert.equal(action, 'block');
    assert.ok(expression.length <= WAF_EXPRESSION_LIMIT);
  }

  for (const [name, expressions] of [
    ['one rule', wafRules(small).map(({ expression }) => expression)],
    ['split rules', rules.map(({ expression }) => expression)],
  ] as const) {
    const region = name === 'one rule' ? 'calgary' : ids[39]!;
    const blocked = (request: HostedRequest) =>
      expressions.some((expression) => blocks(expression, request));
    const root = `/${V1}/regions/${region}`;
    for (const file of ['maps.pmtiles', 'routing.tar', 'search.sqlite'])
      assert.equal(blocked({ path: `${root}/${file}` }), false, `${name} ${file}`);
    assert.equal(blocked({ path: `/${V1}/resources.tar.gz` }), false, name);
    for (const request of [
      { path: `/${V1}/regions/unpublished/maps.pmtiles` },
      { path: `/${V1}/regions/${region}/resources.tar.gz` },
      { path: `${root}/maps.pmtiles.bak` },
      { path: '/' },
      { path: `${root}/routing.tar`, method: 'HEAD' },
      { path: `${root}/routing.tar`, query: 'x=1' },
      { path: `${root}/routing.tar`, headers: ['accept', 'origin'] },
    ])
      assert.equal(blocked(request), true, `${name} ${JSON.stringify(request)}`);
    // Other hosts of the zone are untouched.
    assert.equal(blocked({ host: 'navoss-api.yassin.app', path: '/', method: 'POST' }), false);
  }
});

test('a list too long even when split is refused', () => {
  const ids = Array.from({ length: 64 }, (_, index) => `region-with-a-long-name-${index}`);
  assert.throws(
    () => wafRules([manifest(V1, ids), manifest('2026-12-01-v1-aaaaaaaaaaaa', ids)]),
    /publish fewer packs at once/,
  );
});

test('unsafe or inconsistent URLs are refused rather than written into a rule', () => {
  const withUrl = (url: string) => ({
    regions: [{ artifacts: { maps: { url, byteSize: 1 } } }],
  });
  assert.throws(
    () => wafExpression([withUrl('http://navoss-offline.yassin.app/a')]),
    /plain HTTPS/,
  );
  assert.throws(() => wafExpression([withUrl(`${HOST}/a?x=1`)]), /plain HTTPS/);
  assert.throws(() => wafExpression([withUrl(`${HOST}/a"b`)]), /Unexpected path/);
  assert.throws(
    () =>
      wafExpression([
        manifest(V1, ['calgary']),
        { regions: [{ artifacts: { maps: { url: 'https://other.example/a', byteSize: 1 } } }] },
      ]),
    /share one host/,
  );
  assert.throws(() => wafExpression([{ regions: [] }]), /no regions/);
  assert.throws(
    () => wafExpression([{ regions: [{ artifacts: { maps: {} } }] }]),
    /url and byteSize/,
  );
});

test('artifacts above 512 MiB are reported, the measured 524,743,452-byte file is not', () => {
  assert.equal(CACHE_LIMIT_BYTES, 536_870_912);
  assert.deepEqual(oversizedArtifacts([manifest(V1, ['alberta'], 524_743_452)]), []);
  assert.deepEqual(oversizedArtifacts([manifest(V1, ['alberta'], CACHE_LIMIT_BYTES + 1)]), [
    { url: `${HOST}/${V1}/regions/alberta/maps.pmtiles`, byteSize: CACHE_LIMIT_BYTES + 1 },
  ]);
});
