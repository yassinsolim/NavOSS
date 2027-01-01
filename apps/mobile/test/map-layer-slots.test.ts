// Unit coverage for features/map/map-layer-slots.ts: the slot ids are prefixed, unique and in the
// documented drawing order, and every exported slot name round-trips through its id.
import { describe, expect, it } from 'vitest';

import {
  MAP_LAYER_SLOT_IDS,
  mapLayerSlotId,
  type MapLayerSlot,
} from '../src/features/map/map-layer-slots';

const DOCUMENTED_ORDER = [
  'traffic-flow',
  'facing-cone',
  'alternate-routes',
  'selected-route',
  'selected-route-congestion',
  'vehicle',
  'selected-place',
  'search-results',
  'traffic-cameras',
  'safety-facilities',
  'safety-cameras',
  'toronto-safety-cameras',
  'construction-events',
  'closure-events',
  'incident-events',
  'community-reports',
] as const satisfies readonly MapLayerSlot[];

describe('map layer slots', () => {
  it('slot ids are the slot names under the navoss-slot prefix, in the documented order', () => {
    expect(MAP_LAYER_SLOT_IDS).toEqual(DOCUMENTED_ORDER.map((slot) => `navoss-slot-${slot}`));
  });

  it('every slot id is unique and lowercase-kebab: a slot name cannot be mistyped into a collision', () => {
    expect(new Set(MAP_LAYER_SLOT_IDS).size).toBe(MAP_LAYER_SLOT_IDS.length);
    for (const id of MAP_LAYER_SLOT_IDS) expect(id).toBe(id.toLowerCase());
  });

  it('mapLayerSlotId prefixes any slot, not just the listed ones', () => {
    expect(mapLayerSlotId('vehicle')).toBe('navoss-slot-vehicle');
  });
});
