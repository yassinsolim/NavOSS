/**
 * The drawing order of everything NavOSS puts over the basemap, bottom to top: traffic flow, the
 * compass cone, route lines, the vehicle, then point symbols. While a route is drawn, traffic
 * flow sits between its casing and its line instead, or beneath the basemap's labels when the
 * style names them.
 *
 * MapLibre places a layer when it is added: without an anchor it goes on top of everything
 * already there, whatever its place in the JSX. A route planned after the vehicle and the
 * destination dot were drawn would cover both, and Android adds sources again in hash order after
 * a style change. Each slot is an invisible layer that stays mounted, and every NavOSS layer is
 * added directly beneath its own slot, so the order holds however late a layer arrives.
 */
const MAP_LAYER_SLOT_NAMES = [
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
] as const;

export type MapLayerSlot = (typeof MAP_LAYER_SLOT_NAMES)[number];

export function mapLayerSlotId(slot: MapLayerSlot): string {
  return `navoss-slot-${slot}`;
}

/** Every slot layer id, bottom to top. */
export const MAP_LAYER_SLOT_IDS: readonly string[] = MAP_LAYER_SLOT_NAMES.map(mapLayerSlotId);
