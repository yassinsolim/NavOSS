import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/check-release-exclusions.sh', import.meta.url));
// A 64-bit arm64 Mach-O executable header with no load commands.
const MACH_O_HEADER = Buffer.from(
  'cffaedfe0c000001000000000200000000000000000000000000000000000000',
  'hex',
);
const DEBUG_CODE =
  'NavOSSDevelopmentAttestationProvider NavOSSCommunitySimulatorHarness ' +
  'NavOSSRestoreSimulatorHarness checkpointWillWrite speechWillStart NAVOSS_COMMUNITY_E2E ' +
  'NAVOSS_RESTORE_E2E NavOSSDevelopmentAppAttestTeamID development-key.';

let directory;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'navoss-exclusions-'));
  // Xcode's tools read Mach-O files; these stand-ins print the file, which holds plain names.
  const tools = join(directory, 'bin');
  mkdirSync(tools);
  for (const [name, body] of [
    ['file', 'echo "Mach-O 64-bit executable arm64"'],
    ['nm', 'cat "$2"'],
    ['strings', 'cat "$2"'],
  ]) {
    writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(tools, name), 0o755);
  }
});

afterEach(() => {
  rmSync(directory, { force: true, recursive: true });
});

function checkApp(archive, binary) {
  const app = join(directory, archive, 'Products', 'Applications', 'NavOSS.app');
  mkdirSync(app, { recursive: true });
  if (binary !== undefined) {
    writeFileSync(join(app, 'NavOSS'), Buffer.concat([MACH_O_HEADER, Buffer.from(binary)]));
    chmodSync(join(app, 'NavOSS'), 0o755);
  }
  return spawnSync('sh', [script, app], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(directory, 'bin')}${delimiter}${process.env.PATH ?? ''}` },
  });
}

it.each(['NavOSS.xcarchive', 'NavOSS 2026-12-14, 10.05.xcarchive'])(
  'finds debug code in %s',
  (archive) => {
    const result = checkApp(archive, DEBUG_CODE);
    expect(result.stdout.match(/^PRESENT/gm)).toHaveLength(9);
    expect(result.stdout).not.toContain('absent');
    expect(result.status).toBe(1);
  },
);

it('passes a build without debug code', () => {
  const result = checkApp('NavOSS 2026-12-14, 10.05.xcarchive', 'NavOSSNavigationEngine');
  expect(result.stdout.match(/^absent/gm)).toHaveLength(9);
  expect(result.status).toBe(0);
});

it('fails when there is no app binary to scan', () => {
  const result = checkApp('NavOSS.xcarchive');
  expect(result.stdout).not.toContain('absent');
  expect(result.status).toBe(2);
});
