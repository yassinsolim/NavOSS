import { describe, expect, it } from 'vitest';

import { canonicalClosureRoadName } from '../src/route-closures/events.js';

describe('canonicalClosureRoadName edge forms', () => {
  it('canonically abbreviates every street-type spelling, including case and NFKC input', () => {
    expect(canonicalClosureRoadName('34 AVENUE NW')).toBe('34 av nw');
    expect(canonicalClosureRoadName('34 Av NW')).toBe('34 av nw');
    expect(canonicalClosureRoadName('34 Ave. NW')).toBe('34 av nw');
    expect(canonicalClosureRoadName('Bow Trail SW')).toBe('bow tr sw');
    expect(canonicalClosureRoadName('Deerfoot  Trail')).toBe('deerfoot tr');
    expect(canonicalClosureRoadName('Elbow Drive')).toBe('elbow dr');
    expect(canonicalClosureRoadName('Crowchild Trail N.W.')).toBe('crowchild tr n w');
  });

  it('reduces every highway spelling, including embedded and suffixed forms, to one name', () => {
    expect(canonicalClosureRoadName('Highway 2')).toBe('highway:2');
    expect(canonicalClosureRoadName('HIGHWAY 2')).toBe('highway:2');
    expect(canonicalClosureRoadName('hwy 2')).toBe('highway:2');
    expect(canonicalClosureRoadName('Hwy-2')).toBe('highway:2');
    expect(canonicalClosureRoadName('Highway  2')).toBe('highway:2');
    expect(canonicalClosureRoadName('  Highway 2  ')).toBe('highway:2');
    expect(canonicalClosureRoadName('Hwy 2A')).toBe('highway:2a');
    expect(canonicalClosureRoadName('highway2')).toBe('highway:2');
  });

  it('keeps highway numbers distinct from each other and from other roads', () => {
    expect(canonicalClosureRoadName('Highway 1')).not.toBe(canonicalClosureRoadName('Highway 2'));
    expect(canonicalClosureRoadName('Highway 1A')).not.toBe(canonicalClosureRoadName('Highway 1'));
  });

  it('never invents structure for a name it cannot map', () => {
    expect(canonicalClosureRoadName('')).toBe('');
    expect(canonicalClosureRoadName('Highway')).toBe('hi');
    expect(canonicalClosureRoadName('Hwy.')).toBe('hi');
    expect(canonicalClosureRoadName('\u2160 Highway')).toBe('i hi');
    expect(canonicalClosureRoadName('highway:2')).toBe('hi 2');
    // A prefixed province marker is not a highway alias: it must not match plain 'Highway 2'.
    expect(canonicalClosureRoadName('Alberta Highway 2')).toBe('alberta hi 2');
    expect(canonicalClosureRoadName('Alberta Highway 2')).not.toBe(
      canonicalClosureRoadName('Highway 2'),
    );
  });

  it('normalizes ordinal suffixes and punctuation so a feed name matches the graph name', () => {
    expect(canonicalClosureRoadName('5th Avenue SW')).toBe(canonicalClosureRoadName('5 Avenue SW'));
    expect(canonicalClosureRoadName('22nd Street')).toBe(canonicalClosureRoadName('22 Street'));
    expect(canonicalClosureRoadName('3rd Street N.W.')).toBe(
      canonicalClosureRoadName('3 Street N.W.'),
    );
  });

  it('never invents structure for a name it cannot map', () => {
    expect(canonicalClosureRoadName('')).toBe('');
    expect(canonicalClosureRoadName('Highway')).toBe('hi');
    expect(canonicalClosureRoadName('Hwy.')).toBe('hi');
    expect(canonicalClosureRoadName('\u2160 Highway')).toBe('i hi');
    // A prefixed province marker is not a highway alias: it must not match plain 'Highway 2'.
    expect(canonicalClosureRoadName('Alberta Highway 2')).toBe('alberta hi 2');
    expect(canonicalClosureRoadName('Alberta Highway 2')).not.toBe(
      canonicalClosureRoadName('Highway 2'),
    );
  });
});
