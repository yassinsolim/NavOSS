import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Runs the real script with stand-ins for GitHub and the model. The `gh` stand-in applies the
// script's own --json and --jq arguments with jq, as `gh` does.
const GH = `#!/bin/sh
command="$2"
number="$3"
fields="" filter="" body=""
while [ $# -gt 0 ]; do
  case "$1" in
    --json) fields="$2"; shift ;;
    --jq) filter="$2"; shift ;;
    --body-file) body="$2"; shift ;;
  esac
  shift
done
case "$command" in
  list) jq "map({$fields})" "$STATE/list.json" | jq -r "$filter" ;;
  view)
    if [ "$fields" = comments ] && [ -e "$STATE/unreachable-$number" ]; then exit 1; fi
    jq ".[] | select(.number == $number) | {$fields}" "$STATE/list.json" | jq -r "\${filter:-.}"
    ;;
  diff) echo "diff" ;;
  comment) cat "$body" > "$STATE/posted-$number.md" ;;
esac
`;
const OMP = `#!/bin/sh
cat > /dev/null
if [ -e "$STATE/signal" ]; then kill -TERM "$PPID"; fi
printf 'VERDICT: approve\\n\\nNo findings.\\n'
`;

const hasTools = spawnSync('sh', ['-c', 'command -v jq']).status === 0;
let state: string;

type PullRequest = Record<string, unknown>;

function pullRequest(number: number, overrides: PullRequest = {}): PullRequest {
  return {
    author: { login: 'yassinsolim' },
    baseRefName: 'main',
    body: '',
    comments: [],
    files: [],
    headRefName: 'branch',
    headRefOid: String(number).repeat(40),
    isCrossRepository: false,
    isDraft: false,
    number,
    statusCheckRollup: [{ conclusion: 'SUCCESS', name: 'test', status: 'COMPLETED' }],
    title: '',
    ...overrides,
  };
}

function marker(number: number, viewerDidAuthor: boolean) {
  return {
    body: `Reviewed\n<!-- navoss-omp-review:${String(number).repeat(40)} -->`,
    viewerDidAuthor,
  };
}

function run(pullRequests: PullRequest[]) {
  writeFileSync(join(state, 'list.json'), JSON.stringify(pullRequests));
  const result = spawnSync('sh', [join(state, 'review.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NAVOSS_CHECKOUT: join(state, 'checkout'),
      NAVOSS_GH: join(state, 'gh'),
      NAVOSS_OMP: join(state, 'omp'),
      NAVOSS_REVIEW_DIAGNOSTICS: join(state, 'diagnostics'),
      NAVOSS_REVIEW_LOCK: join(state, 'lock'),
      STATE: state,
    },
  });
  const posted = readdirSync(state)
    .map((name) => /^posted-(\d+)\.md$/u.exec(name)?.[1])
    .filter((number) => number !== undefined)
    .map(Number)
    .sort((left, right) => left - right);
  return { posted, status: result.status };
}

// CI must run these; a developer machine without jq or a POSIX shell skips them.
describe.skipIf(!hasTools && process.env.CI === undefined)('review-ready-prs.sh', () => {
  beforeEach(() => {
    state = mkdtempSync(join(tmpdir(), 'navoss-review-test-'));
    mkdirSync(join(state, 'checkout', '.git'), { recursive: true });
    const script = readFileSync(
      new URL('../../../scripts/review-ready-prs.sh', import.meta.url),
      'utf8',
    );
    for (const [name, text] of [
      // A Windows checkout may carry CRLF line endings, which sh does not accept.
      ['review.sh', script.replaceAll('\r\n', '\n')],
      ['gh', GH],
      ['omp', OMP],
    ] as const) {
      writeFileSync(join(state, name), text);
      chmodSync(join(state, name), 0o755);
    }
  });
  afterEach(() => {
    rmSync(state, { force: true, recursive: true });
  });

  it('never reviews a pull request from a fork', () => {
    expect(run([pullRequest(1, { isCrossRepository: true }), pullRequest(2)])).toEqual({
      posted: [2],
      status: 0,
    });
  });

  it('reviews every ready pull request in one run', () => {
    expect(run([pullRequest(1), pullRequest(2), pullRequest(3)]).posted).toEqual([1, 2, 3]);
  });

  it('skips a commit it reviewed, but not one where someone else posted the marker', () => {
    expect(
      run([
        pullRequest(1, { comments: [marker(1, true)] }),
        pullRequest(2, { comments: [marker(2, false)] }),
      ]).posted,
    ).toEqual([2]);
  });

  it('does not review again when the existing comments cannot be read', () => {
    writeFileSync(join(state, 'unreachable-1'), '');
    expect(run([pullRequest(1), pullRequest(2)])).toEqual({ posted: [2], status: 0 });
  });

  it('stops without posting when terminated, and releases its lock', () => {
    writeFileSync(join(state, 'signal'), '');
    const { posted, status } = run([pullRequest(1), pullRequest(2)]);
    expect(posted).toEqual([]);
    expect(status).toBe(143);
    expect(existsSync(join(state, 'lock'))).toBe(false);
  });
});
