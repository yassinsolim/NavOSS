const DECISION_PREFIX = 'NAVOSS_CARPLAY_PROOF_DECISION ';

export function carPlayProofDecisionApplied(output, { action, proposalID, after = 0 }) {
  const lines = output.slice(after).split('\n');
  // The process may still be writing its final line when the runner reads the file.
  lines.pop();
  const line = lines.find((candidate) => candidate.startsWith(DECISION_PREFIX));
  if (line === undefined) return false;
  const decision = /^(applied|rejected) action=(accept|decline) proposal=(\S+) index=([01])$/.exec(
    line.slice(DECISION_PREFIX.length).trim(),
  );
  if (decision === null) throw new Error(`Malformed CarPlay proof decision: ${line}`);
  const [, result, observedAction, observedProposalID, index] = decision;
  if (
    observedAction !== action ||
    observedProposalID !== proposalID ||
    Number(index) !== (action === 'accept' ? 0 : 1)
  ) {
    throw new Error(`CarPlay proof expected ${action} of ${proposalID}, received: ${line}`);
  }
  if (result !== 'applied') throw new Error(`CarPlay proof decision was rejected: ${line}`);
  return true;
}
