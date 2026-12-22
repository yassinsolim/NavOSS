import { describe, expect, it } from 'vitest';

import { feedbackKey, feedbackStatusChange } from '../../../scripts/feedback-workflow-lib.mjs';

const reviewId = 'fbe6f7cf-8176-499d-8f73-0fcf858d85f0';
const otherId = '0a51ad3d-55f0-4b8c-9a70-34fd1f0de9b2';
const item = { key: feedbackKey(reviewId) };
const other = { key: feedbackKey(otherId) };

describe('resolving or rejecting approved feedback', () => {
  it('removes an approved item whose server row the 90-day sweep already deleted', () => {
    expect(feedbackStatusChange(item.key, [otherId], [item, other])).toEqual({
      remaining: [other],
      reviewId: undefined,
    });
  });

  it('updates the server row while it is still in review', () => {
    expect(feedbackStatusChange(item.key, [otherId, reviewId], [item, other])).toEqual({
      remaining: [other],
      reviewId,
    });
  });

  it('refuses a key known neither to the server nor to the inbox', () => {
    expect(() => feedbackStatusChange(item.key, [otherId], [other])).toThrow(
      `No reviewed feedback exists for ${item.key}.`,
    );
  });
});
