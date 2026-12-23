import type { SearchResult } from '@navoss/contracts';
import { describe, expect, it } from 'vitest';

import { searchResultSubtitle } from '../src/features/map/search-result-category.js';

function result(name: string, label: string): SearchResult {
  return {
    category: 'address',
    center: { latitude: 43.6488, longitude: -79.3817 },
    confidence: 0.9,
    id: 'nominatim:way:1',
    label,
    name,
  };
}

describe('search result subtitles outside Alberta and British Columbia', () => {
  it.each([
    [
      'First Canadian Place',
      'First Canadian Place, 100 King Street West, Toronto, Ontario',
      '100 King Street West, Toronto, Ontario',
    ],
    ['Depot', 'Depot, 12, Main Street, Regina, SK', '12 Main Street, Regina, SK'],
    ['Musée', 'Musée, 1 Rue Laurier, Québec, Québec', '1 Rue Laurier, Québec, Québec'],
  ])('keeps the city of %s next to its province', (name, label, expected) => {
    expect(searchResultSubtitle(result(name, label))).toBe(expected);
  });

  it('leaves a label without a street, or without a city, as it was', () => {
    expect(
      searchResultSubtitle(
        result('100 King Street West', '100 King Street West, Toronto, Ontario'),
      ),
    ).toBe('Toronto, Ontario');
    expect(searchResultSubtitle(result('Toronto', 'Toronto, Ontario'))).toBe('Ontario');
  });
});
