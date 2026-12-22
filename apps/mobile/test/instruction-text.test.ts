import { describe, expect, it } from 'vitest';

import {
  presentedInstruction,
  readableRoadNames,
} from '../src/features/navigation/instruction-text.js';

describe('route step text', () => {
  it('reads a Valhalla highway reference joined to a street name as two names', () => {
    // Recorded from production /v1/routes, 2026-11-13 (Highway 1 / 16 Avenue NW in Calgary).
    expect(presentedInstruction('Turn left onto 1/16 Avenue NW.', 'turn')).toBe(
      'Turn left onto Highway 1 / 16 Avenue NW.',
    );
    expect(readableRoadNames('Keep right to take Deerfoot Trail/2 toward Airport.')).toBe(
      'Keep right to take Deerfoot Trail / Highway 2 toward Airport.',
    );
    expect(readableRoadNames('Turn right onto 1A/Crowchild Trail NW.')).toBe(
      'Turn right onto Highway 1A / Crowchild Trail NW.',
    );
    expect(readableRoadNames('Turn left onto Macleod Trail/Highway 2A.')).toBe(
      'Turn left onto Macleod Trail / Highway 2A.',
    );
  });

  it('keeps a number that begins a street or signed-direction name as written', () => {
    // Recorded from production /v2/routes, 2026-12-22 (Yellowhead Trail, Edmonton; Conestoga
    // Parkway, Kitchener; Highway 115, Peterborough; Trans-Canada Highway, Kamloops).
    expect(
      readableRoadNames('Take exit 394 onto 50 Street/125 Avenue toward Business Route.'),
    ).toBe('Take exit 394 onto 50 Street / 125 Avenue toward Business Route.');
    expect(readableRoadNames('Take the 7 East/8 East ramp.')).toBe(
      'Take the 7 East / 8 East ramp.',
    );
    expect(readableRoadNames('Take exit 45B onto 7 North/7 West toward Fowlers Corners.')).toBe(
      'Take exit 45B onto 7 North / 7 West toward Fowlers Corners.',
    );
    expect(
      readableRoadNames('Turn left to take the 1 EAST/5 NORTH/97 SOUTH ramp toward Salmon Arm.'),
    ).toBe('Turn left to take the 1 EAST / 5 NORTH / 97 SOUTH ramp toward Salmon Arm.');
    // Also recorded there: a bare number is still a highway, whatever follows it.
    expect(readableRoadNames('Take the 53/Fairway Road exit.')).toBe(
      'Take the Highway 53 / Fairway Road exit.',
    );
    // Recorded there too (Kitchener): the number of a road named by a capitalised word before it
    // is part of that name. Regional Road 58 was shown as "RR Highway 58".
    expect(readableRoadNames('Turn right onto RR 58/Fischer-Hallman Road.')).toBe(
      'Turn right onto RR 58 / Fischer-Hallman Road.',
    );
    // Not recorded: the reverse order, and a bare number before a comma or the end of the text.
    expect(readableRoadNames('Take the Fairway Road/53 exit.')).toBe(
      'Take the Fairway Road / Highway 53 exit.',
    );
    expect(readableRoadNames('Turn left onto Macleod Trail/2A, then keep left.')).toBe(
      'Turn left onto Macleod Trail / Highway 2A, then keep left.',
    );
    expect(readableRoadNames('Macleod Trail/2A')).toBe('Macleod Trail / Highway 2A');
  });

  it('leaves single names, spaced slashes and already readable text alone', () => {
    for (const text of [
      'Turn left onto Macleod Trail SE.',
      'Take exit 248 toward Calgary.',
      'Turn left onto Highway 1 / 16 Avenue NW.',
      'Continue on Highway 2/Deerfoot Trail.'.replace('2/', '2 / '),
    ]) {
      expect(readableRoadNames(text)).toBe(text);
      expect(readableRoadNames(readableRoadNames(text))).toBe(text);
    }
    expect(readableRoadNames('Continue on Highway 2/Deerfoot Trail.')).toBe(
      'Continue on Highway 2 / Deerfoot Trail.',
    );
  });

  it('does not say arrived while the destination is still ahead', () => {
    expect(presentedInstruction('You have arrived at your destination.', 'arrive')).toBe(
      'Your destination is ahead.',
    );
    expect(presentedInstruction('Your destination is on the right.', 'arrive')).toBe(
      'Your destination is on the right.',
    );
  });
});
