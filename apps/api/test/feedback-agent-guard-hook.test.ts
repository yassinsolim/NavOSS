import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const hook = fileURLToPath(
  new URL('../../../scripts/block-private-feedback-tools.mjs', import.meta.url),
);

/** What the hook answers for one tool call: its denial reason, or undefined when it allows it. */
function denial(toolInput: unknown): string | undefined {
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_input: toolInput }),
  });
  expect(result.status).toBe(0);
  if (result.stdout === '') return undefined;
  const { hookSpecificOutput } = JSON.parse(result.stdout) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
  };
  expect(hookSpecificOutput.permissionDecision).toBe('deny');
  return hookSpecificOutput.permissionDecisionReason;
}

describe('private feedback hook', () => {
  it.each([
    ['a quoted script path', 'node "scripts/feedback-review.mjs" redact'],
    ['a quoted subcommand', "node scripts/feedback-review.mjs 'redact'"],
    ['a line continuation', 'node scripts/feedback-review.mjs \\\n  redact'],
    ['a PowerShell line continuation', 'node scripts/feedback-review.mjs `\n  redact'],
    ['a quoted Windows path', 'node ".\\scripts\\feedback-review.mjs" redact'],
    ['an escaped package script', 'corepack pnpm feedback\\:redact'],
    [
      'a JavaScript argument list',
      "execFileSync('node', ['scripts/feedback-review.mjs', 'redact'], { stdio: 'inherit' })",
    ],
  ])('blocks raw redaction written with %s', (_name, command) => {
    expect(denial({ command })).toMatch(/outside an AI session/u);
  });

  it('blocks a raw query whose table name is escaped for the shell', () => {
    const command = 'echo SELECT description FROM contribution\\_submissions | psql navoss';
    expect(denial({ command })).toMatch(/aggregate beta-feedback counts/u);
  });

  it.each([
    ['the counts command', 'node "scripts/feedback-review.mjs" counts'],
    [
      'the canonical aggregate',
      'SELECT status, type, count(*) FROM contribution_submissions GROUP BY status, type ORDER BY status, type;',
    ],
    ['an unrelated quoted command', 'git log --grep "redact"'],
  ])('allows %s', (_name, command) => {
    expect(denial({ command })).toBeUndefined();
  });
});
