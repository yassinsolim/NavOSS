import type { Coordinate } from '@navoss/contracts';
import type { StyleSpecification } from '@maplibre/maplibre-react-native';
import { useEffect, useState } from 'react';
import type { ColorSchemeName } from 'react-native';

import {
  DEFAULT_MAP_PREFERENCES,
  isDarkMapStyle,
  loadCustomizedMapStyle,
  loadMapPreferences,
  type MapPreferences,
  mapStyleInputs,
  mapStyleUrl,
  saveMapPreferences,
} from '@/features/map/map-preferences';
import { isCarPlayVisualHarness } from '@/features/navigation/native-navigation';
import {
  hasInstalledOfflineRegion,
  offlineMapChoice,
  offlineStyleSource,
  useOfflineState,
} from '@/features/offline/offline-maps';
import { retryUntilLoaded } from '@/lib/retry';

export interface MapPreferencesState {
  preferences: MapPreferences;
  /** Applies and persists. Persistence is best effort; the in-memory choice always wins. */
  updatePreferences: (preferences: MapPreferences) => void;
}

export function useMapPreferences(): MapPreferencesState {
  const [preferences, setPreferences] = useState(DEFAULT_MAP_PREFERENCES);

  useEffect(() => {
    if (isCarPlayVisualHarness()) return;
    let active = true;
    void loadMapPreferences().then((stored) => {
      if (active) setPreferences(stored);
    });
    return () => {
      active = false;
    };
  }, []);

  const updatePreferences = (next: MapPreferences) => {
    setPreferences(next);
    void saveMapPreferences(next).catch(() => {
      console.warn('Map preferences could not be saved locally.');
    });
  };

  return { preferences, updatePreferences };
}

export interface MapStyleState {
  /** Whether the basemap is dark, for the status bar and anything drawn directly on the map. */
  darkMap: boolean;
  mapStyle: string | StyleSpecification;
  /** The basemap is drawn from a downloaded offline region. */
  offline: boolean;
}

/**
 * The basemap style. It reloads only when something that changes the style document changes:
 * the preset, the system appearance behind `automatic`, a basemap-layer toggle, or which map
 * (hosted or a downloaded region) the view is drawn from. Route colour, navigation orientation and
 * overlay toggles are drawn by our own layers and never reload it.
 */
export function useMapStyle(
  preferences: MapPreferences,
  colorScheme: ColorSchemeName,
  /** The centre of the settled view; undefined until the camera first settles. */
  viewCenter: Coordinate | undefined,
): MapStyleState {
  const { showBuildings, showPlaces, showTransit, stylePreset } = mapStyleInputs(preferences);
  const [mapStyle, setMapStyle] = useState<string | StyleSpecification>(() =>
    mapStyleUrl(DEFAULT_MAP_PREFERENCES.stylePreset, colorScheme),
  );
  const [offline, setOffline] = useState(false);
  // Only the facts that change which style to draw: an installed region, connectivity, the
  // prefer-offline setting and the region under the view. Neither download progress nor moving
  // the map within a region may rebuild the style.
  const offlineState = useOfflineState();
  const offlineKey = [
    offlineState.regions
      .filter((region) => region.installedVersion !== undefined)
      .map((region) => `${region.id}@${region.installedVersion ?? ''}`)
      .join(','),
    String(offlineState.networkAvailable),
    String(offlineState.preferOffline),
    offlineMapChoice(offlineState, viewCenter),
  ].join('|');
  const offlineInstalled = hasInstalledOfflineRegion(offlineState);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const inputs = { showBuildings, showPlaces, showTransit, stylePreset };
    const localStyles = offlineInstalled ? offlineStyleSource(viewCenter) : undefined;
    // The previous style stays on screen until the next one is ready, so a change never flashes
    // through an uncustomised basemap.
    retryUntilLoaded(() => loadCustomizedMapStyle(inputs, colorScheme, fetch, localStyles), {
      // Meanwhile the map loads the hosted style itself, without the driver's layer choices.
      onFailure: () => {
        setMapStyle(mapStyleUrl(stylePreset, colorScheme));
        setOffline(false);
      },
      signal,
    }).then(
      (loaded) => {
        if (signal.aborted) return;
        setMapStyle(loaded.style);
        setOffline(loaded.offline);
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [
    colorScheme,
    offlineInstalled,
    offlineKey,
    showBuildings,
    showPlaces,
    showTransit,
    stylePreset,
  ]);

  return { darkMap: isDarkMapStyle(stylePreset, colorScheme), mapStyle, offline };
}
