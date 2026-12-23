// Checks, before a TestFlight build, that the entered release tag names what is checked out.
//
//   RELEASE_TAG=ios-v0.1.0 node apps/mobile/scripts/verify-ios-release-ref.mjs
//
// A manual run builds the branch it was started from, whatever tag was entered: retrying the
// ios-v0.2.0 release from `main` would upload today's `main` under that name. So when the tag exists
// on `origin`, the checkout must be the commit it names. While no such tag exists (every build of
// 0.1.0 so far), the entered tag only confirms the app version, and the run says what it builds.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function fail(message) {
  console.error(message);
  process.exit(1);
}

const tag = process.env.RELEASE_TAG;
const ref = process.env.GITHUB_REF || 'the current checkout';
const { version } = JSON.parse(readFileSync('apps/mobile/app.json', 'utf8')).expo;
const expected = `ios-v${version}`;
if (tag !== expected) fail(`Expected ${expected}, received ${tag}`);

const head = git('rev-parse', 'HEAD');
// An annotated tag is listed twice: as the tag object, then, as `^{}`, as the commit it names.
const name = `refs/tags/${tag}`;
const listed = git('ls-remote', 'origin', name, `${name}^{}`)
  .split('\n')
  .filter(Boolean)
  .map((line) => line.split('\t'));
const tagged = (listed.find(([, entry]) => entry === `${name}^{}`) ?? listed[0])?.[0];

if (tagged && tagged !== head) {
  fail(
    `${tag} is ${tagged}, but this run checked out ${head} from ${ref}. ` +
      `Start the workflow from the tag (gh workflow run <workflow> --ref ${tag} -f release_tag=${tag}), ` +
      'or raise expo.version to release newer work.',
  );
}

console.log(
  tagged
    ? `Building ${tag} (${head})`
    : `::notice title=No ${tag} tag::Building ${head} from ${ref}; the tag does not exist, so it only confirms the app version.`,
);
