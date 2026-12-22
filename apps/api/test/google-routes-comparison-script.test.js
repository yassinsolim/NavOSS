import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(
  new URL('../scripts/google-routes-comparison.mjs', import.meta.url),
);
const benchmarkPath = fileURLToPath(
  new URL('../scripts/route-quality-calgary-50.json', import.meta.url),
);
const benchmarkText = readFileSync(benchmarkPath, 'utf8');
const benchmark = JSON.parse(benchmarkText);
const caseIds = benchmark.corridors.flatMap(({ destinationAnchorId, originAnchorId }) => [
  `${originAnchorId}-to-${destinationAnchorId}`,
  `${destinationAnchorId}-to-${originAnchorId}`,
]);

// Answers every Google request with one route and appends a line to the request log.
const googleStub = `data:text/javascript,${encodeURIComponent(`
  import { appendFileSync } from 'node:fs';
  globalThis.fetch = async () => {
    appendFileSync(process.env.TEST_REQUEST_LOG, 'request\\n');
    return Response.json({
      routes: [{ distanceMeters: 10000, duration: '700s', staticDuration: '600s' }],
    });
  };
`)}`;

describe('google-routes-comparison.mjs', () => {
  let directory;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'navoss-google-comparison-'));
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  function compare(results) {
    const resultPath = join(directory, 'navoss.json');
    const outputPath = join(directory, 'comparison.json');
    const requestLog = join(directory, 'requests.log');
    writeFileSync(
      resultPath,
      JSON.stringify({
        benchmarkDefinitionHash: createHash('sha256').update(benchmarkText).digest('hex'),
        benchmarkId: benchmark.benchmarkId,
        results,
        total: results.length,
      }),
    );
    const { status, stderr } = spawnSync(process.execPath, ['--import', googleStub, scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GOOGLE_ROUTES_API_KEY: 'not-a-real-key-for-tests',
        GOOGLE_ROUTES_COMPARISON_OUTPUT: outputPath,
        NAVOSS_ROUTE_QUALITY_RESULT: resultPath,
        ROUTE_QUALITY_CASES: benchmarkPath,
        TEST_REQUEST_LOG: requestLog,
      },
    });
    return {
      output: existsSync(outputPath) ? JSON.parse(readFileSync(outputPath, 'utf8')) : undefined,
      requests: existsSync(requestLog)
        ? readFileSync(requestLog, 'utf8').trim().split('\n').length
        : 0,
      status,
      stderr,
    };
  }

  const measured = () =>
    caseIds.map((id) => ({ failures: [], id, metrics: { distanceKm: 11, durationMinutes: 10 } }));

  it('refuses a result with a failed case before it calls Google', () => {
    const results = measured();
    // What route-quality.mjs records for a case whose request failed.
    results[3] = { failures: ['HTTP 503'], id: caseIds[3], metrics: { latencyMs: 9 } };

    const { output, requests, status, stderr } = compare(results);

    expect(stderr).toContain(`cases without a route: ${caseIds[3]}`);
    expect(status).not.toBe(0);
    expect(requests).toBe(0);
    expect(output).toBeUndefined();
  });

  it('compares every case of a complete result', () => {
    const { output, requests, status } = compare(measured());

    expect(status).toBe(0);
    expect(requests).toBe(caseIds.length);
    expect(output.count).toBe(caseIds.length);
    expect(output.distanceSignedDeltaPercent.median).toBeCloseTo(10);
  });
});
