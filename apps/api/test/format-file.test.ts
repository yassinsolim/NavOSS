import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { formatFile } from '../scripts/format-file.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

describe('formatting a generated table', () => {
  it('runs the workspace Prettier on every platform, with spaces in the path', () => {
    const directory = mkdtempSync(join(tmpdir(), 'navoss format '));
    directories.push(directory);
    const path = join(directory, 'table.json');
    writeFileSync(path, '{\n  "pair": [\n    1,\n    2\n  ]\n}\n');
    formatFile(path);
    expect(readFileSync(path, 'utf8')).toBe('{\n  "pair": [1, 2]\n}\n');
  });
});
