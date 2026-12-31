import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Runs the real infra/offline/prepare-inputs.sh with a stand-in Geofabrik (`curl`) and `osmium`.
// A stand-in extract holds its own URL and the data timestamp that `osmium fileinfo` reports.
const script = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  'infra/offline/prepare-inputs.sh',
);
const options = {
  skip:
    (process.platform !== 'linux' || spawnSync('jq', ['--version']).status !== 0) &&
    'GNU coreutils and jq are required',
};
const CURL = `#!/usr/bin/env bash
set -euo pipefail
while (( $# )); do
  case $1 in
    -o) output=$2; shift ;;
    https://*) url=$1 ;;
  esac
  shift
done
echo "$url" >> "$FAKE_LOG"
timestamp=2026-12-25T21:21:35Z
[[ -n \${FAKE_STALE:-} && $url == *"$FAKE_STALE"* ]] && timestamp=2026-12-01T21:21:35Z
body="\${url%.md5} $timestamp"
if [[ $url == *.md5 ]]; then
  echo "$(echo "$body" | md5sum | cut -d' ' -f1)  $(basename "\${url%.md5}")" > "$output"
else
  echo "$body" > "$output"
fi
`;
const OSMIUM = `#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'fileinfo -g') cut -d' ' -f2 "$4" ;;
  'fileinfo --extended') [[ -s $3 ]] ;;
  'merge --overwrite') output=$4; shift 4; cat "$@" > "$output" ;;
  'merge --output') output=$3; shift 3; cat "$@" > "$output" ;;
  *) exit 2 ;;
esac
`;

async function createFixture(context) {
  const directory = await mkdtemp(join(tmpdir(), 'navoss-offline-inputs-'));
  context.after(() => rm(directory, { force: true, recursive: true }));
  const bin = join(directory, 'bin');
  await mkdir(bin);
  for (const [name, body] of Object.entries({ curl: CURL, osmium: OSMIUM })) {
    await writeFile(join(bin, name), body);
    await chmod(join(bin, name), 0o755);
  }
  const inputs = join(directory, 'inputs');
  const log = join(directory, 'curl.log');
  await writeFile(log, '');
  return {
    downloads: async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean),
    inputs,
    run: (args, env = {}) =>
      spawnSync('bash', [script, args[0], inputs, ...args.slice(1)], {
        encoding: 'utf8',
        env: { ...process.env, ...env, FAKE_LOG: log, PATH: `${bin}:${process.env.PATH}` },
      }),
  };
}

test(
  'builds the Alberta and British Columbia input without any new argument',
  options,
  async (context) => {
    const { downloads, inputs, run } = await createFixture(context);
    const result = run(['261225']);
    assert.equal(result.status, 0, result.stderr);
    const files = await readdir(inputs);
    assert.ok(files.includes('alberta-british-columbia-261225.osm.pbf'), files.join());
    assert.deepEqual(JSON.parse(await readFile(join(inputs, 'data.json'), 'utf8')), {
      dataDate: '2026-12-25',
      osmTimestamp: '2026-12-25T21:21:35Z',
    });
    assert.equal((await downloads()).length, 4);
    // Finished inputs are immutable: a second run downloads and rebuilds nothing.
    assert.equal(run(['261225']).status, 0);
    assert.equal((await downloads()).length, 4);
  },
);

test(
  'merges the named state and province extracts under their own label',
  options,
  async (context) => {
    const { downloads, inputs, run } = await createFixture(context);
    const paths = ['north-america/canada/ontario', 'north-america/us/michigan'];
    const result = run(['261225', 'ontario-michigan', ...paths]);
    assert.equal(result.status, 0, result.stderr);
    const merged = await readFile(join(inputs, 'ontario-michigan-261225.osm.pbf'), 'utf8');
    for (const path of paths) {
      assert.ok(merged.includes(`/${path}-261225.osm.pbf`), merged);
      assert.ok((await downloads()).some((url) => url.endsWith(`/${path}-261225.osm.pbf`)));
    }
  },
);

test('refuses to merge extracts of different moments', options, async (context) => {
  const { inputs, run } = await createFixture(context);
  const result = run(
    ['261225', 'north', 'north-america/canada/manitoba', 'north-america/canada/yukon'],
    { FAKE_STALE: 'yukon' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /yukon-261225\.osm\.pbf holds data of 2026-12-01T21:21:35Z/u);
  assert.ok(!(await readdir(inputs)).includes('north-261225.osm.pbf'));
});

test('refuses labels and paths that could leave the input directory', options, async (context) => {
  const { downloads, run } = await createFixture(context);
  for (const args of [
    ['261225', '../escape', 'north-america/us/texas'],
    ['261225', 'texas', 'north-america/../../etc'],
    ['26-12-25'],
  ]) {
    assert.equal(run(args).status, 64, args.join(' '));
  }
  assert.deepEqual(await downloads(), []);
});
