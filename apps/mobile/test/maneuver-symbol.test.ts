import { describe, expect, it } from 'vitest';

import { maneuverDirection } from '../src/features/navigation/maneuver-direction.js';
import { maneuverSymbol } from '../src/features/navigation/maneuver-symbol.js';

describe('maneuverSymbol', () => {
  it('draws a roundabout counter-clockwise, as Canadian traffic circulates', () => {
    expect(maneuverSymbol(maneuverDirection('roundabout-enter', 'right'))).toEqual({
      android: 'replay',
      ios: 'arrow.counterclockwise',
    });
  });

  it('keeps left and right turns on their own side on both platforms', () => {
    expect(maneuverSymbol('left')).toEqual({ android: 'turn_left', ios: 'arrow.turn.up.left' });
    expect(maneuverSymbol('right')).toEqual({ android: 'turn_right', ios: 'arrow.turn.up.right' });
  });
});
