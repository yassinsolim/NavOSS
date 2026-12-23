import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../scripts/verify-ios-release-ref.mjs');

let root;
let work;

const git = (...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-C', work, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();

function commit(message) {
  git('commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', message);
  return git('rev-parse', 'HEAD');
}

const verify = (tag) =>
  spawnSync(process.execPath, [script], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, RELEASE_TAG: tag, GITHUB_REF: 'refs/heads/main' },
  });

describe('iOS release ref check', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'navoss-release-ref-'));
    work = join(root, 'work');
    mkdirSync(join(work, 'apps/mobile'), { recursive: true });
    writeFileSync(
      join(work, 'apps/mobile/app.json'),
      JSON.stringify({ expo: { version: '0.2.0' } }),
    );
    execFileSync('git', ['init', '--quiet', '--bare', join(root, 'origin.git')]);
    git('init', '--quiet');
    git('remote', 'add', 'origin', join(root, 'origin.git'));
    git('add', '.');
    commit('release');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each([
    ['lightweight', []],
    ['annotated', ['--annotate', '--no-sign', '-m', 'NavOSS 0.2.0']],
  ])('refuses to build newer work under an existing %s tag', (_kind, options) => {
    const released = git('rev-parse', 'HEAD');
    git('tag', ...options, 'ios-v0.2.0');
    git('push', '--quiet', 'origin', 'ios-v0.2.0');
    expect(verify('ios-v0.2.0')).toMatchObject({ status: 0 });

    const newer = commit('merged after the release');
    // CI's shallow checkout of a branch has no local tags: only `origin` knows it.
    git('tag', '--delete', 'ios-v0.2.0');

    const result = verify('ios-v0.2.0');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`ios-v0.2.0 is ${released}`);
    expect(result.stderr).toContain(newer);
  });

  it('builds an untagged version and says which commit it is', () => {
    const result = verify('ios-v0.2.0');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(git('rev-parse', 'HEAD'));
  });

  it('refuses a tag for another app version', () => {
    expect(verify('ios-v0.1.0')).toMatchObject({
      status: 1,
      stderr: expect.stringContaining('Expected ios-v0.2.0, received ios-v0.1.0'),
    });
  });

  it('fails when origin cannot be asked for the tag', () => {
    git('remote', 'set-url', 'origin', join(root, 'missing.git'));
    expect(verify('ios-v0.2.0').status).not.toBe(0);
  });
});
