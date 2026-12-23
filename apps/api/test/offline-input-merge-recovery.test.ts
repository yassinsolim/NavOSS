import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../../infra/offline/prepare-inputs.sh', import.meta.url));
const MERGED = 'alberta-british-columbia-261101.osm.pbf';

// Like the real tool, `merge` refuses an output that exists unless told to overwrite it.
const OSMIUM = `#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == fileinfo ]]; then
  if [[ $2 == -g ]]; then echo 2026-11-01T21:21:00Z; fi
  exit 0
fi
shift
overwrite=false
output=
while (( $# )); do
  case $1 in
    --overwrite) overwrite=true ;;
    --output) output=$2; shift ;;
  esac
  shift
done
if [[ -e $output && $overwrite == false ]]; then
  echo "Open failed for '$output': File exists" >&2
  exit 1
fi
echo merged > "$output"
`;
const JQ = '#!/usr/bin/env bash\necho "{}"\n';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

// The script runs in the Linux builder image and needs GNU date and coreutils.
describe.runIf(process.platform === 'linux')('offline input preparation', () => {
  it('replaces the partial file an interrupted merge left behind', () => {
    const root = mkdtempSync(join(tmpdir(), 'navoss-offline-inputs-'));
    roots.push(root);
    const bin = join(root, 'bin');
    const inputs = join(root, 'inputs');
    mkdirSync(bin);
    mkdirSync(inputs);
    writeFileSync(join(bin, 'osmium'), OSMIUM, { mode: 0o755 });
    writeFileSync(join(bin, 'jq'), JQ, { mode: 0o755 });
    for (const region of ['alberta', 'british-columbia']) {
      const name = `${region}-261101.osm.pbf`;
      writeFileSync(join(inputs, name), region);
      const md5 = createHash('md5').update(region).digest('hex');
      writeFileSync(join(inputs, `${name}.md5`), `${md5}  ${name}\n`);
    }
    const partial = join(inputs, `${MERGED}.partial.osm.pbf`);
    writeFileSync(partial, 'interrupted');

    execFileSync('bash', [script, '261101', inputs], {
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` },
      stdio: 'pipe',
    });

    expect(readFileSync(join(inputs, MERGED), 'utf8')).toBe('merged\n');
    expect(existsSync(partial)).toBe(false);
    expect(readFileSync(join(inputs, 'SHA256SUMS'), 'utf8')).toContain(`  ${MERGED}\n`);
  });
});
