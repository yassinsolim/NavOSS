import type { RouteAlternativeV2, SafetyCamera, SearchResult } from '@navoss/contracts';
import { createElement, Fragment, type PropsWithChildren, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface MountedLayer {
  afterId?: string;
  beforeId?: string;
  id: string;
  source: string;
}

const rendered = vi.hoisted(() => ({ layers: [] as MountedLayer[] }));

vi.mock('@maplibre/maplibre-react-native', async () => {
  const { createContext, useContext } = await import('react');
  const SourceId = createContext('');
  const Source = ({ children, id }: PropsWithChildren<{ id: string }>) => (
    <SourceId.Provider value={id}>{children}</SourceId.Provider>
  );
  return {
    GeoJSONSource: Source,
    Layer: ({ afterId, beforeId, id }: Omit<MountedLayer, 'source'>) => {
      rendered.layers.push({ afterId, beforeId, id, source: useContext(SourceId) });
      return null;
    },
    LayerAnnotation: Source,
    UserLocation: ({ children }: { children?: ReactNode }) =>
      createElement(Fragment, null, children),
  };
});
vi.mock('@/features/community/community', () => ({
  communityReportFeatures: () => ({ features: [], type: 'FeatureCollection' }),
}));

// react-dom ships without type declarations.
const { renderToStaticMarkup } = await vi.importActual<{
  renderToStaticMarkup: (node: ReactNode) => string;
}>('react-dom/server');
const { MapLayers } = await import('../src/features/map/components/map-layers.js');
const { createValueStore } = await import('../src/lib/value-store.js');
type MapLayersProps = Parameters<typeof MapLayers>[0];

const here = { latitude: 51.0447, longitude: -114.0719 };
const route = (id: string) =>
  ({
    geometry: [
      [-114.0719, 51.0447],
      [-114.0236, 51.0458],
    ],
    id,
    steps: [],
  }) as unknown as RouteAlternativeV2;
const congested = {
  features: [
    {
      geometry: {
        coordinates: [
          [-114.07, 51.04],
          [-114.06, 51.05],
        ],
        type: 'LineString' as const,
      },
      properties: { congestion: 'slow' as const, level: 'slow' },
      type: 'Feature' as const,
    },
  ],
  type: 'FeatureCollection' as const,
};
const camera = { coordinate: here, enforcement: [], id: 'camera' } as unknown as SafetyCamera;

const browsing: MapLayersProps = {
  alternateRoutes: [],
  basemapLabelLayerId: undefined,
  communityReports: [],
  darkMap: false,
  deviceHeadingStore: createValueStore<number | undefined>(90),
  displayedSelectedRoute: undefined,
  freeDriveTrackStore: createValueStore({}),
  isNavigating: false,
  roadEvents: [],
  routeColor: 'teal' as MapLayersProps['routeColor'],
  safetyCameras: [camera],
  safetyFacilities: [],
  searchResults: [],
  selectedResult: { center: here, id: 'zoo', name: 'Zoo' } as unknown as SearchResult,
  selectedRouteCongestion: undefined,
  showRoadEvents: true,
  showSafetyCameras: true,
  showSafetyFacilities: true,
  showUserLocation: true,
  torontoSafetyCameras: [],
  trafficCameras: [],
  trafficFlow: { features: [], type: 'FeatureCollection' },
  userCoordinate: here,
  userHeading: 90,
  vehicleCoordinate: here,
  vehicleStyle: 'arrow',
  zoomStepStore: createValueStore<number | undefined>(15),
};
const guiding: MapLayersProps = {
  ...browsing,
  alternateRoutes: [route('alternate')],
  communityReports: [{} as MapLayersProps['communityReports'][number]],
  displayedSelectedRoute: route('selected'),
  isNavigating: true,
  selectedRouteCongestion: congested as MapLayersProps['selectedRouteCongestion'],
  showUserLocation: false,
  trafficFlow: congested as MapLayersProps['trafficFlow'],
};

function layersOf(props: MapLayersProps): MountedLayer[] {
  rendered.layers = [];
  renderToStaticMarkup(<MapLayers {...props} />);
  return rendered.layers;
}

/**
 * MapLibre's own rule (`MLRNLayer` on both platforms): a layer is inserted beside its anchor, on
 * top of everything without one, and waits when its anchor is not on the map yet.
 */
function drawnOrder(added: readonly MountedLayer[]): string[] {
  const order: string[] = [];
  const waiting = new Map<string, MountedLayer[]>();
  const add = (layer: MountedLayer) => {
    if (order.includes(layer.id)) return;
    const anchor = layer.afterId ?? layer.beforeId;
    if (anchor !== undefined && !order.includes(anchor)) {
      waiting.set(anchor, [...(waiting.get(anchor) ?? []), layer]);
      return;
    }
    const index =
      anchor === undefined
        ? order.length
        : order.indexOf(anchor) + (layer.afterId === undefined ? 0 : 1);
    order.splice(index, 0, layer.id);
    const released = waiting.get(layer.id) ?? [];
    waiting.delete(layer.id);
    released.forEach(add);
  };
  added.forEach(add);
  expect([...waiting.keys()]).toEqual([]);
  return order.filter((id) => !id.startsWith('navoss-slot-'));
}

const GUIDANCE_ORDER = [
  'navoss-facing-cone-fill',
  'alternate-route-lines',
  'selected-route-casing',
  'community-traffic-flow-line',
  'selected-route-line',
  'selected-route-congestion-line',
  'navoss-vehicle-puck-symbol',
  'selected-place-halo',
  'selected-place-dot',
  'search-result-dots',
  'search-result-labels',
  'safety-camera-symbols',
  'official-construction-events',
  'road-closure-events',
  'road-incident-events',
  'community-reports',
];

describe('map layer order', () => {
  beforeEach(() => {
    rendered.layers = [];
  });

  it('keeps a route planned after the vehicle and destination were drawn beneath them', () => {
    const vehicleShown = layersOf({ ...browsing, isNavigating: true });

    expect(drawnOrder([...vehicleShown, ...layersOf(guiding)])).toEqual(GUIDANCE_ORDER);
  });

  it('keeps the same order when the sources come back in another order after a style change', () => {
    const sources = Map.groupBy(layersOf(guiding), ({ source }) => source);

    expect(drawnOrder([...sources.values()].reverse().flat())).toEqual(GUIDANCE_ORDER);
  });

  it('draws traffic flow beneath every NavOSS layer when the basemap has no label layer', () => {
    const flow = layersOf({ ...browsing, trafficFlow: guiding.trafficFlow });

    expect(drawnOrder([...layersOf(browsing), ...flow])[0]).toBe('community-traffic-flow-line');
  });
});

describe('compass cone', () => {
  const coneShown = (props: MapLayersProps) =>
    layersOf(props).some(({ id }) => id === 'navoss-facing-cone-fill');

  it('leaves with the vehicle when the position is no longer shown', () => {
    expect(coneShown(browsing)).toBe(true);
    expect(coneShown({ ...browsing, showUserLocation: false })).toBe(false);
  });

  it('stays during guidance, which shows the vehicle without the free-drive location', () => {
    expect(coneShown(guiding)).toBe(true);
  });
});
