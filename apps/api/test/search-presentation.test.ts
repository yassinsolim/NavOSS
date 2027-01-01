import { describe, expect, it } from 'vitest';

import { canonicalSearchName, civicAddress } from '../src/search-presentation.js';

describe('civicAddress', () => {
  it('puts the number before the street in Canada and after it in Mexico', () => {
    expect(civicAddress('222', 'Avenida Reforma', 'mx')).toBe('Avenida Reforma 222');
    expect(civicAddress('800', 'Macleod Trail SE', 'ca')).toBe('800 Macleod Trail SE');
    // No country at all: the domestic order, like every provider without the field.
    expect(civicAddress('12', 'Rue Saint-Paul', undefined)).toBe('12 Rue Saint-Paul');
  });

  it('leaves a road without a number alone, whatever the country', () => {
    expect(civicAddress(undefined, 'Trans-Canada Highway', 'mx')).toBe('Trans-Canada Highway');
    expect(civicAddress(undefined, 'Bloor Street', undefined)).toBe('Bloor Street');
  });
});

describe('canonicalSearchName', () => {
  it('strips suite numbers and the corporate suffixes providers append', () => {
    expect(canonicalSearchName('Shoppers Drug Mart #142')).toBe('shoppers drug mart');
    expect(canonicalSearchName('Real Canadian Superstore Incorporated')).toBe(
      'real canadian superstore',
    );
    // The suffix repeats only when separated by whitespace or a period.
    expect(canonicalSearchName('London Drugs Ltd. Wholesale')).toBe('london drugs ltd');
  });

  it('keeps names whose suffix is part of the business, not boilerplate', () => {
    // "Corporation" only comes off at the end, and never a name that is nothing but it.
    expect(canonicalSearchName('The Corporation')).toBe('the');
    // A second word after the suffix keeps it: the store is not a "store" in the database.
    expect(canonicalSearchName('Patagonia Inc Store')).toBe('patagonia inc store');
  });
});
