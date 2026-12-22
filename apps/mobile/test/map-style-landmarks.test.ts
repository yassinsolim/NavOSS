import type { StyleSpecification } from '@maplibre/maplibre-react-native';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn() },
}));

import {
  DEFAULT_MAP_PREFERENCES,
  loadCustomizedMapStyle,
} from '../src/features/map/map-preferences.js';

// Like the hosted dark style: no landmark layers, so those come from a second download.
const darkStyle: StyleSpecification = {
  layers: [
    { id: 'background', paint: { 'background-color': '#000000' }, type: 'background' },
    { id: 'building', source: 'openmaptiles', 'source-layer': 'building', type: 'fill' },
  ],
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.example/planet' } },
  version: 8,
};

function landmarksUnavailable(input: RequestInfo | URL): Promise<Response> {
  if (typeof input === 'string' && input.endsWith('/dark')) {
    return Promise.resolve(new Response(JSON.stringify(darkStyle), { status: 200 }));
  }
  return Promise.resolve(new Response('', { status: 503 }));
}

const preferences = {
  ...DEFAULT_MAP_PREFERENCES,
  showBuildings: false,
  stylePreset: 'night',
} as const;

describe('a hosted style whose landmark layers cannot be downloaded', () => {
  it("still applies the driver's map choices", async () => {
    const loaded = await loadCustomizedMapStyle(preferences, 'dark', landmarksUnavailable);
    const building = loaded.style.layers.find((layer) => layer.id === 'building');
    expect(building?.layout?.visibility).toBe('none');
  });

  it('does not switch an online map to the downloaded region', async () => {
    const loaded = await loadCustomizedMapStyle(preferences, 'dark', landmarksUnavailable, {
      style: () => darkStyle,
      use: false,
    });
    expect(loaded.offline).toBe(false);
  });
});
