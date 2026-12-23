import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

/**
 * Formats one file in place with the workspace's Prettier. It runs through Node because the
 * `corepack` launcher is a `.cmd` file on Windows, which `execFile` cannot start.
 */
export function formatFile(path: string): void {
  const workspace = createRequire(new URL('../../../package.json', import.meta.url));
  execFileSync(
    process.execPath,
    [workspace.resolve('prettier/bin/prettier.cjs'), '--write', path],
    {
      stdio: 'inherit',
    },
  );
}
