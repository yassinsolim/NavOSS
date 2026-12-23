import { execFileSync } from 'node:child_process';
import { posix, resolve } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');

interface DryRun {
  globalCacheInputs: { files: Record<string, string> };
  tasks: { directory: string; inputs: Record<string, string>; taskId: string }[];
}

/**
 * Turbo replays a task's last result while the hash of its declared inputs is unchanged, so a file
 * a task reads from outside its own package must be declared or an edit to it is never tested.
 */
describe('turbo task inputs outside the package', () => {
  let plan: DryRun;

  beforeAll(() => {
    plan = JSON.parse(
      execFileSync(
        process.execPath,
        [resolve(root, 'node_modules/turbo/bin/turbo'), 'run', 'check', 'test', '--dry=json'],
        { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      ),
    ) as DryRun;
  }, 60_000);

  it.each([
    ['@navoss/api#test', 'infra/compose/nominatim-special-phrases.csv'],
    ['@navoss/api#test', 'infra/offline/test/manifest-fixture.json'],
    ['@navoss/api#test', 'scripts/block-private-feedback-tools.mjs'],
    ['@navoss/contracts#check', 'infra/offline/test/manifest-fixture.json'],
    ['@navoss/contracts#test', 'infra/offline/test/manifest-fixture.json'],
    ['@navoss/site#test', 'apps/mobile/app.json'],
    ['@navoss/site#test', 'apps/mobile/assets/images/icon.png'],
  ])('%s reruns when %s changes', (taskId, file) => {
    const task = plan.tasks.find((candidate) => candidate.taskId === taskId);
    // Turbo names inputs relative to the task's package.
    const inputs = Object.keys(task?.inputs ?? {}).map((input) =>
      posix.join(task?.directory.replaceAll('\\', '/') ?? '', input),
    );
    expect(inputs).toContain(file);
  });

  it.each(['eslint.config.mjs', 'tsconfig.base.json'])(
    'every task reruns when %s changes',
    (file) => {
      expect(Object.keys(plan.globalCacheInputs.files)).toContain(file);
    },
  );
});
