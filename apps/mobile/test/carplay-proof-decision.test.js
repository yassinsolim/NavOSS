import { describe, expect, it } from 'vitest';

import { carPlayProofDecisionApplied } from '../scripts/carplay-proof-decision.mjs';

const prefix = 'NAVOSS_CARPLAY_PROOF_DECISION ';
const decline = { action: 'decline', proposalID: 'proposal-1' };

describe('CarPlay proof decision acknowledgement', () => {
  it.each(['accept', 'decline'])('recognizes an applied %s of the captured offer', (action) => {
    const index = action === 'accept' ? 0 : 1;
    const output = `${prefix}applied action=${action} proposal=proposal-1 index=${String(index)}\n`;
    expect(carPlayProofDecisionApplied(output, { ...decline, action })).toBe(true);
  });

  it('does not mistake an expired offer for an applied decline', () => {
    const output =
      'NAVOSS_CARPLAY_PROOF_STATE {"proposal":true,"guidance":false,"routeChanged":false}\n' +
      'NAVOSS_CARPLAY_PROOF_STATE {"proposal":false,"guidance":false,"routeChanged":false,"rerouteDeclined":false}\n';
    expect(carPlayProofDecisionApplied(output, decline)).toBe(false);
  });

  it('fails when the service rejects the tap instead of accepting later offer expiry', () => {
    const output = `${prefix}rejected action=decline proposal=proposal-1 index=1\n`;
    expect(() => carPlayProofDecisionApplied(output, decline)).toThrow('was rejected');
  });

  it.each([
    'applied action=accept proposal=proposal-1 index=0',
    'applied action=decline proposal=another-proposal index=1',
    'applied action=decline proposal=proposal-1 index=0',
  ])('refuses an acknowledgement for a different action, offer or button: %s', (decision) => {
    expect(() => carPlayProofDecisionApplied(`${prefix}${decision}\n`, decline)).toThrow(
      'expected decline of proposal-1',
    );
  });

  it('does not reuse a decision printed before the tap', () => {
    const earlier = `${prefix}applied action=decline proposal=proposal-1 index=1\n`;
    const output = `${earlier}NAVOSS_CARPLAY_PROOF_STATE {"rerouteDeclined":false}\n`;
    expect(carPlayProofDecisionApplied(output, { ...decline, after: earlier.length })).toBe(false);
  });

  it('waits for a complete line rather than parsing a partially written acknowledgement', () => {
    const partial = `${prefix}applied action=decline proposal=proposal-1 index=1`;
    expect(carPlayProofDecisionApplied(partial, decline)).toBe(false);
    expect(carPlayProofDecisionApplied(`${partial}\n`, decline)).toBe(true);
  });

  it('fails closed on an unrecognized decision record', () => {
    expect(() => carPlayProofDecisionApplied(`${prefix}unknown\n`, decline)).toThrow('Malformed');
  });
});
