#!/usr/bin/env node

import { blockedFeedbackToolReason } from './feedback-agent-guard-lib.mjs';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

let reason;
try {
  reason = blockedFeedbackToolReason(JSON.parse(Buffer.concat(chunks).toString('utf8')));
} catch {
  // A guard that cannot read the request cannot clear it.
  reason = 'The feedback privacy guard could not read this tool request.';
}
if (reason !== undefined) {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })}\n`,
  );
}
