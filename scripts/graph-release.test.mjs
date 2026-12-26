import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Runs the real infra/compose/graph-release.sh beside a stand-in `.env`, `docker`, `curl` and
// `check-stack.sh`. The stand-in Valhalla answers /route with the middle of the matrix's own range.
const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const composeSource = join(repositoryRoot, 'infra/compose');
const matrices = join(repositoryRoot, 'apps/api/scripts');
const VERSION = '261225';
const NAME = `valhalla-new-york-quebec-ontario-${VERSION}`;
const options = {
  skip:
    (process.platform !== 'linux' || spawnSync('jq', ['--version']).status !== 0) &&
    'GNU coreutils and jq are required',
};

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function createFixture(context) {
  const directory = await mkdtemp(join(tmpdir(), 'navoss-graph-release-'));
  context.after(() => rm(directory, { force: true, recursive: true }));
  const compose = join(directory, 'compose');
  const bin = join(directory, 'bin');
  const workstation = join(directory, 'workstation');
  const server = join(directory, 'server');
  const stage = join(workstation, NAME);
  const live = join(server, 'valhalla-canada-261114');
  for (const path of [compose, bin, stage, live]) await mkdir(path, { recursive: true });
  for (const file of ['graph-release.sh', 'coverage-areas.sh', 'coverage-areas.tsv']) {
    await copyFile(join(composeSource, file), join(compose, file));
  }
  for (const file of [
    'valhalla_tiles.tar',
    'admins.sqlite',
    'default_speeds.json',
    'timezones.sqlite',
    'valhalla.json',
    'file_hashes.txt',
  ]) {
    await writeFile(join(stage, file), `new ${file}\n`);
    await writeFile(join(live, file), `live ${file}\n`);
  }
  await writeFile(join(stage, `new-york-quebec-ontario-${VERSION}.osm.pbf`), 'extract');
  const hashes = spawnSync(
    'sha256sum',
    ['valhalla_tiles.tar', 'admins.sqlite', 'default_speeds.json', 'timezones.sqlite'],
    { cwd: stage, encoding: 'utf8' },
  );
  await writeFile(join(stage, '.navoss-stage-complete'), hashes.stdout);
  await chmod(live, 0o750);
  await chmod(join(live, 'valhalla_tiles.tar'), 0o640);

  const environment = join(compose, '.env');
  await writeFile(
    environment,
    `NAVOSS_SERVICE_AREAS=ontario,quebec\nVALHALLA_DATA_DIR=${live}\nVALHALLA_MEM_LIMIT=4g\nSECRET=kept\n`,
    { mode: 0o600 },
  );
  const answers = [];
  for (const file of ['route-quality-canada.json', 'route-quality-north-america.json']) {
    const matrix = JSON.parse(await readFile(join(matrices, file), 'utf8'));
    for (const corridor of matrix.corridors) {
      const from = matrix.anchors[corridor.originAnchorId].coordinate;
      const to = matrix.anchors[corridor.destinationAnchorId].coordinate;
      answers.push([
        [from.latitude, from.longitude, to.latitude, to.longitude].join(),
        (corridor.distanceRangeKm[0] + corridor.distanceRangeKm[1]) / 2,
      ]);
    }
  }
  await writeFile(join(directory, 'answers.json'), JSON.stringify(Object.fromEntries(answers)));
  const commands = {
    curl: `#!/bin/sh
case "$*" in
  */status*) exit 0 ;;
  */route*)
    jq --slurpfile answers "$FAKE_DIR/answers.json" --argjson factor "\${FAKE_DISTANCE_FACTOR:-1}" \\
      '{trip: {summary: {length: ($answers[0][[.locations[] | .lat, .lon] | map(tostring) | join(",")] * $factor)}}}' ;;
esac
`,
    docker: `#!/bin/sh
printf '%s\\n' "$*" >>"$FAKE_DIR/calls"
case "$*" in
  inspect*) echo true ;;
  stats*) echo '3.1GiB / 8GiB' ;;
  run*)
    for argument do case "$argument" in *:/custom_files) echo changed >"\${argument%:/custom_files}/valhalla.json" ;; esac; done ;;
esac
`,
  };
  for (const [name, content] of Object.entries(commands)) {
    await writeFile(join(bin, name), content);
    await chmod(join(bin, name), 0o755);
  }
  // Fails for the graph named in FAKE_BAD_GRAPH, as a stack whose checks do not pass.
  await writeFile(
    join(compose, 'check-stack.sh'),
    `#!/bin/sh
graph=$(sed -n 's/^VALHALLA_DATA_DIR=//p' "${environment}")
echo "$graph" >>"$FAKE_DIR/checked"
[ "$graph" != "\${FAKE_BAD_GRAPH:-}" ]
`,
  );
  await chmod(join(compose, 'check-stack.sh'), 0o755);
  const release = (args, env = {}, root = server) =>
    spawnSync('sh', [join(compose, 'graph-release.sh'), ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FAKE_DIR: directory,
        GEOFABRIK_VERSION: VERSION,
        GRAPH_MIN_FREE_GB: '0',
        NAVOSS_ARTIFACT_ROOT: root,
        NAVOSS_ROUTE_MATRICES: matrices,
        PATH: `${bin}:${String(process.env.PATH)}`,
        ...env,
      },
      timeout: 60_000,
    });
  const pack = () => release(['pack', 'new-york', 'quebec', 'ontario'], {}, workstation);
  return {
    compose,
    directory,
    environment,
    live,
    pack,
    packed: join(workstation, 'graph-releases', NAME),
    release,
    server,
    stage,
    target: join(server, NAME),
    workstation,
  };
}

async function installed(context) {
  const fixture = await createFixture(context);
  assert.equal(fixture.pack().status, 0);
  const result = fixture.release(['install', fixture.packed]);
  assert.equal(result.status, 0, result.stderr);
  return fixture;
}

test('packs a finished stage without its extract and never twice', options, async (context) => {
  const fixture = await createFixture(context);

  const packed = fixture.pack();

  assert.equal(packed.status, 0, packed.stderr);
  const files = await readdir(fixture.packed);
  assert.equal(
    files.some((file) => file.endsWith('.pbf')),
    false,
  );
  const description = JSON.parse(await readFile(join(fixture.packed, 'release.json'), 'utf8'));
  assert.deepEqual(description.areas, ['new-york', 'quebec', 'ontario']);
  assert.equal(description.geofabrikVersion, VERSION);
  const again = fixture.pack();
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/u);
});

test('refuses to pack an unfinished or changed stage', options, async (context) => {
  const fixture = await createFixture(context);
  await writeFile(join(fixture.stage, 'admins.sqlite'), 'edited after completion');
  assert.match(fixture.pack().stderr, /changed after it was completed/u);
  await rm(join(fixture.stage, '.navoss-stage-complete'));
  assert.match(fixture.pack().stderr, /is not complete/u);
  assert.equal(await exists(fixture.packed), false);
});

test(
  'checks the routes inside the graph as production would serve it',
  options,
  async (context) => {
    const fixture = await createFixture(context);
    assert.equal(fixture.pack().status, 0);

    const checked = fixture.release(['check', fixture.packed]);

    assert.equal(checked.status, 0, checked.stderr);
    // Cross-border and both matrices, but nothing that leaves the graph's areas.
    assert.match(checked.stdout, /PASS new-york-montreal /u);
    assert.match(checked.stdout, /PASS new-york-albany /u);
    assert.doesNotMatch(checked.stdout, /los-angeles|calgary|detroit/u);
    assert.match(checked.stdout, /3\.1GiB/u);
    const run = (await readFile(join(fixture.directory, 'calls'), 'utf8'))
      .split('\n')
      .find((call) => call.startsWith('run'));
    assert.match(run, /--cap-drop ALL/u);
    // The image rewrites its own files; the release stays exactly as packed.
    assert.equal(
      spawnSync('sha256sum', ['--check', '--quiet', 'SHA256SUMS'], { cwd: fixture.packed }).status,
      0,
    );
    assert.deepEqual(await readdir(join(fixture.workstation, 'graph-releases')), [NAME]);

    const wrong = fixture.release(['check', fixture.packed], { FAKE_DISTANCE_FACTOR: '3' });
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /FAIL new-york-montreal: .* expected \[/u);
  },
);

test('installs beside the live graph with its ownership and mode', options, async (context) => {
  const fixture = await installed(context);

  assert.equal((await stat(fixture.target)).mode & 0o777, 0o750);
  assert.equal((await stat(join(fixture.target, 'valhalla_tiles.tar'))).mode & 0o777, 0o640);
  assert.match(
    await readFile(fixture.environment, 'utf8'),
    new RegExp(`VALHALLA_DATA_DIR=${fixture.live}\n`, 'u'),
  );
  const again = fixture.release(['install', fixture.packed]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /never changed/u);
});

test('refuses a release damaged in transfer', options, async (context) => {
  const fixture = await createFixture(context);
  assert.equal(fixture.pack().status, 0);
  await rm(join(fixture.packed, 'valhalla_tiles.tar'));
  await writeFile(join(fixture.packed, 'valhalla_tiles.tar'), 'truncated');

  const refused = fixture.release(['install', fixture.packed]);

  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /does not match its SHA256SUMS/u);
  assert.equal(await exists(fixture.target), false);
});

test(
  'activates only the graph and its memory limit, and rolls both back',
  options,
  async (context) => {
    const fixture = await installed(context);
    const before = await readFile(fixture.environment, 'utf8');

    const activated = fixture.release(['activate', fixture.target], { GRAPH_MEM_LIMIT: '10g' });

    assert.equal(activated.status, 0, activated.stderr);
    assert.equal(
      await readFile(fixture.environment, 'utf8'),
      before.replace(fixture.live, fixture.target).replace('4g', '10g'),
    );
    assert.equal((await stat(fixture.environment)).mode & 0o777, 0o600);
    const calls = await readFile(join(fixture.directory, 'calls'), 'utf8');
    assert.match(calls, /up -d --no-build --wait .* valhalla api\n/u);
    const backup = /rollback (\S+)/u.exec(activated.stdout)[1];
    assert.equal(await readFile(backup, 'utf8'), before);

    await writeFile(
      fixture.environment,
      `${await readFile(fixture.environment, 'utf8')}ADDED=later\n`,
    );
    const rolledBack = fixture.release(['rollback', backup]);
    assert.equal(rolledBack.status, 0, rolledBack.stderr);
    assert.equal(await readFile(fixture.environment, 'utf8'), `${before}ADDED=later\n`);
  },
);

test('restores the previous graph when the new one fails its checks', options, async (context) => {
  const fixture = await installed(context);
  const before = await readFile(fixture.environment, 'utf8');

  const failed = fixture.release(['activate', fixture.target], { FAKE_BAD_GRAPH: fixture.target });

  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /is serving again/u);
  assert.equal(await readFile(fixture.environment, 'utf8'), before);
  assert.deepEqual(
    (await readFile(join(fixture.directory, 'checked'), 'utf8')).trim().split('\n'),
    [fixture.live, fixture.target, fixture.live],
  );
});

test('activates nothing on a stack it cannot judge or serve', options, async (context) => {
  const fixture = await installed(context);
  const before = await readFile(fixture.environment, 'utf8');
  const refuse = async (content, message, env = {}) => {
    await writeFile(fixture.environment, content);
    const refused = fixture.release(['activate', fixture.target], env);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, message);
    assert.equal(await readFile(fixture.environment, 'utf8'), content);
  };

  await refuse(
    before.replace('ontario,quebec', 'canada'),
    /declares alberta, .*which this graph lacks/u,
  );
  await refuse(`${before}COMMUNITY_TRAFFIC_MODE=live\n`, /verified traffic graph/u);
  await refuse(before, /fails its own checks before any change/u, {
    FAKE_BAD_GRAPH: fixture.live,
  });
  assert.equal(await exists(join(fixture.directory, 'calls')), false);
});

test('does not roll back under areas declared since', options, async (context) => {
  const fixture = await installed(context);
  const activated = fixture.release(['activate', fixture.target]);
  const backup = /rollback (\S+)/u.exec(activated.stdout)[1];
  await writeFile(
    fixture.environment,
    (await readFile(fixture.environment, 'utf8')).replace(
      'ontario,quebec',
      'ontario,quebec,new-york',
    ),
  );

  const refused = fixture.release(['rollback', backup]);

  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /restore that declaration first/u);
});
