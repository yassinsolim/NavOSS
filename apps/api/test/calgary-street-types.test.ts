// Unit coverage for calgary-street-types.ts, which no other test file covers: the label lookup
// must be case-insensitive on the two-letter code, and every alias must resolve to exactly one code.
import { describe, expect, it } from 'vitest';

import {
  CALGARY_STREET_TYPES,
  CALGARY_STREET_TYPE_ALIASES,
  calgaryStreetTypeLabel,
} from '../src/calgary-street-types.js';

describe('calgary street types', () => {
  it('labels the code case-insensitively', () => {
    expect(calgaryStreetTypeLabel('AV')).toBe('Avenue');
    expect(calgaryStreetTypeLabel('av')).toBe('Avenue');
    expect(calgaryStreetTypeLabel('St')).toBe('Street');
  });

  it('an unknown code has no label', () => {
    expect(calgaryStreetTypeLabel('ZZ')).toBeUndefined();
    expect(calgaryStreetTypeLabel('')).toBeUndefined();
  });

  it('every type carries its own code as a lowercase alias', () => {
    for (const [code, streetType] of Object.entries(CALGARY_STREET_TYPES)) {
      expect(CALGARY_STREET_TYPE_ALIASES[code.toLowerCase()]).toBe(code.toLowerCase());
      for (const alias of streetType.aliases) {
        expect(CALGARY_STREET_TYPE_ALIASES[alias]).toBe(code.toLowerCase());
      }
    }
    expect(CALGARY_STREET_TYPE_ALIASES.street).toBe('st');
    expect(CALGARY_STREET_TYPE_ALIASES.ave).toBe('av');
    expect(CALGARY_STREET_TYPE_ALIASES.hwy).toBe('hi');
  });

  it('no alias is shared between two codes', () => {
    const byAlias = new Map<string, string>();
    for (const [code, streetType] of Object.entries(CALGARY_STREET_TYPES)) {
      for (const alias of [code.toLowerCase(), ...streetType.aliases]) {
        const previous = byAlias.get(alias);
        if (previous !== undefined && previous !== code.toLowerCase()) {
          throw new Error(`alias "${alias}" maps to both ${previous} and ${code.toLowerCase()}`);
        }
        byAlias.set(alias, code.toLowerCase());
      }
    }
  });
});
