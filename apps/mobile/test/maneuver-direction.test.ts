import { describe, expect, it } from 'vitest';

import { maneuverDirection } from '../src/features/navigation/maneuver-direction.js';

describe('maneuver direction', () => {
  it('classifies turns from normalized instructions', () => {
    expect(maneuverDirection('turn', 'Turn left onto Macleod Trail SE.')).toBe('left');
    expect(maneuverDirection('turn', 'Turn right onto Airport Road NE.')).toBe('right');
  });

  it('prioritizes U-turns and roundabouts', () => {
    expect(maneuverDirection('turn', 'Make a U-turn.')).toBe('uturn');
    expect(maneuverDirection('rotary', 'Enter the roundabout.')).toBe('roundabout');
  });

  it('recognizes arrival and defaults to straight', () => {
    expect(maneuverDirection('arrive', 'You have arrived at your destination.')).toBe('arrive');
    expect(maneuverDirection('depart', 'Head north.')).toBe('straight');
  });

  it('does not read a direction out of a road name when the step states none', () => {
    // `/v2/routes` gives these maneuver types no modifier.
    expect(maneuverDirection('new name', 'Continue onto New Brighton Drive Southeast.')).toBe(
      'straight',
    );
    expect(maneuverDirection('depart', 'Drive east on New Brighton Drive Southeast.')).toBe(
      'straight',
    );
    expect(maneuverDirection('merge', 'Merge onto Wright Road.')).toBe('straight');
    expect(maneuverDirection('new name', 'Macleod Trail becomes Cartwright Avenue.')).toBe(
      'straight',
    );
  });

  it('takes the first stated side when a later road name holds the other', () => {
    expect(maneuverDirection('turn', 'Turn right onto Left Bank Road.')).toBe('right');
    expect(maneuverDirection('turn', 'Turn left onto Right Angle Road.')).toBe('left');
    expect(maneuverDirection('fork', 'Keep left at the fork.')).toBe('left');
  });
});

describe('maneuver direction from route data', () => {
  it('prefers the stated modifier over reading the instruction', () => {
    // Recorded Deerfoot Trail exit 248: the text says nothing about the side.
    expect(
      maneuverDirection('off ramp', 'Take exit 248 toward Glenmore Trail.', 'slight right'),
    ).toBe('slight-right');
    expect(maneuverDirection('turn', 'Turn right onto Left Bank Road.', 'right')).toBe('right');
    expect(maneuverDirection('turn', 'Make a U-turn.', 'uturn')).toBe('uturn');
    expect(maneuverDirection('roundabout', 'Enter the roundabout.', 'right')).toBe('roundabout');
    expect(maneuverDirection('arrive', 'Your destination is on the left.', 'left')).toBe('arrive');
  });
});
