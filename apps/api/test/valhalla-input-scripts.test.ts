import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Runs the real scripts with stand-ins for the tools whose failure each case needs.
const OSMIUM = `#!/bin/sh
for last do :; done
case "$1 $*" in
  tags-filter*)
    while [ "$1" != --output ]; do shift; done
    echo filtered > "$2"
    ;;
  fileinfo*data.count.ways*)
    case "$last" in *partial*) echo 90 ;; *) echo 100 ;; esac
    ;;
  check-refs*--check-relations*)
    case "$last" in
      *partial*)
        if [ -n "$DIE_ON_FILTERED" ]; then echo Killed >&2; exit 137; fi
        echo "Ways      in relations missing: $FILTERED_GAPS" >&2
        ;;
      *) echo "Ways      in relations missing: 5" >&2 ;;
    esac
    exit 1
    ;;
esac
`;
// Copies like cp, but the first copy to the rollback database stops half way, as on a full disk.
const CP = `#!/bin/sh
for last do :; done
case "$last" in
  *pre-country-parent*)
    if [ ! -e "$STATE/copy-failed" ]; then
      : > "$STATE/copy-failed"
      printf 'orig' > "$last"
      echo 'cp: No space left on device' >&2
      exit 1
    fi
    ;;
esac
exec /bin/cp "$@"
`;
const RUNTIME = `#!/bin/sh
for sql do :; done
case "$sql" in
  *"BEGIN IMMEDIATE"*) ;;
  *"ST_Covers(country.geom"*) echo '1|4|0|0' ;;
  "SELECT COUNT(*) FROM admins WHERE admin_level = 4 AND iso_code = '"*) echo 2 ;;
  *) echo '4|0|0' ;;
esac
`;

const hasShell = spawnSync('sh', ['-c', ':']).status === 0;
let state: string;

function executable(name: string, text: string) {
  writeFileSync(join(state, 'bin', name), text);
  chmodSync(join(state, 'bin', name), 0o755);
}

function run(script: string, argument: string, env: Record<string, string> = {}) {
  // A Windows checkout may carry CRLF line endings, which sh does not accept.
  const source = readFileSync(
    new URL(`../../../infra/compose/${script}`, import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n');
  writeFileSync(join(state, script), source);
  // repair-valhalla-admins.sh reads its province table relative to its own path.
  writeFileSync(
    join(state, 'coverage-areas.tsv'),
    readFileSync(new URL('../../../infra/compose/coverage-areas.tsv', import.meta.url), 'utf8'),
  );
  return spawnSync(
    'sh',
    [
      '-c',
      'PATH="$(cd "$1/bin" && pwd):$PATH"; exec sh "$2" "$3"',
      'sh',
      state,
      join(state, script),
      argument,
    ],
    { encoding: 'utf8', env: { ...process.env, STATE: state, ...env } },
  );
}

describe.skipIf(process.platform === 'win32' && !hasShell)('Valhalla input scripts', () => {
  beforeEach(() => {
    state = mkdtempSync(join(tmpdir(), 'navoss-valhalla-input-'));
    mkdirSync(join(state, 'bin'));
    mkdirSync(join(state, 'data'));
  });
  afterEach(() => {
    rmSync(state, { force: true, recursive: true });
  });

  describe('filter-routing-pbf.sh', () => {
    const output = 'canada-261114.routing.osm.pbf';

    function filter(env: Record<string, string>) {
      executable('osmium', OSMIUM);
      const input = join(state, 'data', 'canada-261114.osm.pbf');
      writeFileSync(input, 'extract');
      return run('filter-routing-pbf.sh', input, env);
    }

    it('writes no routing input when the relation check of the filtered extract dies', () => {
      const result = filter({ DIE_ON_FILTERED: '1' });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/could not count missing relation members/u);
      expect(readdirSync(join(state, 'data'))).toEqual(['canada-261114.osm.pbf']);
    });

    it('accepts gaps explained by the removed ways and rejects any beyond them', () => {
      const accepted = filter({ FILTERED_GAPS: '15' });
      expect(accepted.stderr).toBe('');
      expect(accepted.status).toBe(0);
      expect(existsSync(join(state, 'data', output))).toBe(true);

      rmSync(join(state, 'data', output));
      const rejected = filter({ FILTERED_GAPS: '16' });
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toMatch(/11 relation members missing beyond the removed ways/u);
      expect(existsSync(join(state, 'data', output))).toBe(false);
    });
  });

  it('repair-valhalla-admins.sh keeps a complete rollback database after a failed copy', () => {
    executable('cp', CP);
    executable('runtime', RUNTIME);
    const data = join(state, 'data');
    writeFileSync(join(data, 'admins.sqlite'), 'original-admin-database');

    const failed = run('repair-valhalla-admins.sh', data, { CONTAINER_RUNTIME: 'runtime' });
    expect(failed.status).toBe(1);
    expect(readFileSync(join(data, 'admins.sqlite'), 'utf8')).toBe('original-admin-database');

    const repeated = run('repair-valhalla-admins.sh', data, { CONTAINER_RUNTIME: 'runtime' });
    expect(repeated.stderr).toBe('');
    expect(repeated.status).toBe(0);
    expect(readFileSync(join(data, 'admins.pre-country-parent.sqlite'), 'utf8')).toBe(
      'original-admin-database',
    );
  });
});
