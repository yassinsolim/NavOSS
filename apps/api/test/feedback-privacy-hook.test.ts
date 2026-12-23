import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const hook = resolve(import.meta.dirname, '../../../scripts/block-private-feedback-tools.mjs');

function decision(input: string): string | undefined {
  const run = spawnSync(process.execPath, [hook], { encoding: 'utf8', input });
  expect(run.status).toBe(0);
  if (run.stdout === '') return undefined;
  const answer = JSON.parse(run.stdout) as {
    hookSpecificOutput: { permissionDecision: string };
  };
  return answer.hookSpecificOutput.permissionDecision;
}

describe('feedback privacy hook', () => {
  it.each(['', '{"tool_input":{"command":"pnpm feedback:red'])(
    'denies a request it cannot read: %j',
    (input) => {
      expect(decision(input)).toBe('deny');
    },
  );

  it('denies raw redaction and leaves other requests alone', () => {
    expect(decision(JSON.stringify({ tool_input: { command: 'pnpm feedback:redact' } }))).toBe(
      'deny',
    );
    expect(decision(JSON.stringify({ tool_input: { command: 'pnpm test' } }))).toBeUndefined();
  });
});
