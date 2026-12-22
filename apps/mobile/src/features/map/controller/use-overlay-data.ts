import type {
  OfficialSafetyCamera,
  SafetyCamera,
  SafetyFacility,
  TrafficCamera,
  TrafficFlowResponse,
} from '@navoss/contracts';
import { startTransition, useEffect, useRef, useState } from 'react';

import { startTrafficFlowRefresh, type TrafficFlowCache } from '@/features/community/traffic-flow';

import type { MapRegion } from '@/features/map/map-region';
import { startOverlayLoad } from '@/features/map/overlay-load';
import { createRoadEventLoader, startRoadEventRefresh } from '@/features/map/road-event-refresh';
import {
  type MapRoadEvent,
  nextRoadEventView,
  roadEventFeedForMapRegion,
  type RoadEventSnapshot,
  roadEventSnapshotApplies,
  type RoadEventView,
} from '@/features/map/road-events';
import {
  fetchOfficialRoadEvents,
  fetchOfficialSafetyCameras,
  fetchRoadEvents,
  fetchSafetyCameras,
  fetchSafetyFacilities,
  fetchTrafficCameras,
  fetchTrafficFlow,
} from '@/lib/api';

const NO_EVENTS: readonly MapRoadEvent[] = [];

export interface OverlayData {
  kelownaSafetyFacilities: readonly SafetyFacility[];
  kelownaTrafficCameras: readonly TrafficCamera[];
  /** The map region has an official road-event feed (whether or not it has loaded). */
  roadEventFeedAvailable: boolean;
  /** A registered province without an official feed (its name), for the "no feed" state. */
  roadEventNoFeedProvince: string | undefined;
  roadEventRefreshDelayed: boolean;
  /** Undefined until the active region's first snapshot arrives. */
  roadEventSnapshot: RoadEventSnapshot | undefined;
  /** In effect now, newest first by the source's own time. */
  roadEvents: readonly MapRoadEvent[];
  safetyCameras: readonly SafetyCamera[];
  torontoSafetyCameras: readonly OfficialSafetyCamera[];
  /** The last community traffic-flow snapshot, while the layer is wanted. */
  trafficFlow: TrafficFlowResponse | undefined;
  /** The latest flow request failed (the last snapshot, if any, stays drawn until it expires). */
  trafficFlowFailed: boolean;
}

/**
 * Regional overlay data: official road events, enforcement cameras, traffic webcams and public
 * safety facilities. Each is fetched only for the exact region that publishes it and is dropped
 * when the driver leaves that region, so the map never shows another city's data.
 *
 * Community traffic flow is fetched here too, for the visible grid-aligned box, only while the
 * driver has the traffic layer on and the server declares live traffic, and never sooner than the
 * snapshot's own `validUntil`, even when the layer is hidden and shown again. Community reports come through the native bridge (`useCommunity`),
 * which shares its cache with CarPlay.
 */
export function useOverlayData({
  inTorontoCameraBounds,
  mapRegion,
  showRoadEvents,
  trafficFlowQuery,
}: {
  inTorontoCameraBounds: boolean;
  mapRegion: MapRegion;
  showRoadEvents: boolean;
  /** `bbox` for `/v2/traffic/flow`; undefined when the layer is off, unavailable or too wide. */
  trafficFlowQuery: string | undefined;
}): OverlayData {
  const [safetyCameras, setSafetyCameras] = useState<readonly SafetyCamera[]>([]);
  const [roadEventState, setRoadEventState] = useState<{
    snapshot: RoadEventSnapshot;
    view: RoadEventView;
  }>();
  const [roadEventRefreshDelayed, setRoadEventRefreshDelayed] = useState(false);
  const [torontoSafetyCameras, setTorontoSafetyCameras] = useState<readonly OfficialSafetyCamera[]>(
    [],
  );
  const [kelownaTrafficCameras, setKelownaTrafficCameras] = useState<readonly TrafficCamera[]>([]);
  const [kelownaSafetyFacilities, setKelownaSafetyFacilities] = useState<readonly SafetyFacility[]>(
    [],
  );
  const [trafficFlow, setTrafficFlow] = useState<TrafficFlowResponse>();
  const [trafficFlowFailed, setTrafficFlowFailed] = useState(false);
  const trafficFlowCache = useRef<TrafficFlowCache>(new Map());
  const roadEventFeed = roadEventFeedForMapRegion(mapRegion);
  const {
    legacy: legacyRegion,
    noFeedProvince: roadEventNoFeedProvince,
    provincial: provincialRegion,
  } = roadEventFeed;

  useEffect(() => {
    if (trafficFlowQuery === undefined) {
      // Hidden, not forgotten: the cache keeps each snapshot until its `validUntil`.
      setTrafficFlow(undefined);
      setTrafficFlowFailed(false);
      return;
    }
    return startTrafficFlowRefresh({
      bbox: trafficFlowQuery,
      cache: trafficFlowCache.current,
      load: (bbox, signal) => fetchTrafficFlow({ bbox, signal }),
      onFailure: (cached) => {
        // A published value is never shown after its epoch: only a still-valid snapshot stays.
        setTrafficFlowFailed(true);
        setTrafficFlow(cached);
      },
      onResponse: (response) => {
        startTransition(() => {
          setTrafficFlow(response);
          setTrafficFlowFailed(false);
        });
      },
    });
  }, [trafficFlowQuery]);

  useEffect(() => {
    if (!inTorontoCameraBounds) {
      setTorontoSafetyCameras([]);
      return;
    }
    return startOverlayLoad(
      (signal) => fetchOfficialSafetyCameras({ region: 'toronto-on', signal }),
      (response) => {
        startTransition(() => {
          setTorontoSafetyCameras(response.cameras);
        });
      },
    );
  }, [inTorontoCameraBounds]);

  useEffect(() => {
    if (mapRegion !== 'kelowna-bc') {
      setKelownaTrafficCameras([]);
      setKelownaSafetyFacilities([]);
      return;
    }
    const stopCameras = startOverlayLoad(
      (signal) => fetchTrafficCameras({ region: 'kelowna-bc', signal }),
      (response) => {
        startTransition(() => {
          setKelownaTrafficCameras(response.cameras);
        });
      },
    );
    const stopFacilities = startOverlayLoad(
      (signal) => fetchSafetyFacilities({ region: 'kelowna-bc', signal }),
      (response) => {
        startTransition(() => {
          setKelownaSafetyFacilities(response.facilities);
        });
      },
    );
    return () => {
      stopCameras();
      stopFacilities();
    };
  }, [mapRegion]);

  useEffect(() => {
    if (mapRegion !== 'calgary-ab') {
      setSafetyCameras([]);
      return;
    }
    return startOverlayLoad(
      (signal) => fetchSafetyCameras({ signal }),
      (response) => {
        startTransition(() => {
          setSafetyCameras(response.cameras);
        });
      },
    );
  }, [mapRegion]);

  useEffect(() => {
    setRoadEventRefreshDelayed(false);
    if (!showRoadEvents || (provincialRegion === undefined && legacyRegion === undefined)) return;
    return startRoadEventRefresh({
      load: createRoadEventLoader({
        feed: { legacy: legacyRegion, provincial: provincialRegion },
        fetchCalgary: (signal) => fetchRoadEvents({ signal }),
        fetchOfficial: (region, signal) => fetchOfficialRoadEvents({ region, signal }),
        publish: (snapshot) => {
          startTransition(() => {
            setRoadEventState({
              snapshot,
              view: nextRoadEventView(undefined, snapshot, Date.now()),
            });
          });
        },
      }),
      // Every minute, including through failed refreshes, so held events keep expiring. State
      // changes only when the events in effect or their availability do.
      onClock: (now) => {
        setRoadEventState((previous) => {
          if (previous === undefined) return previous;
          const view = nextRoadEventView(previous.view, previous.snapshot, now);
          return view === previous.view ? previous : { ...previous, view };
        });
      },
      onDelayedChange: setRoadEventRefreshDelayed,
    });
  }, [legacyRegion, provincialRegion, showRoadEvents]);

  const roadEventCurrent =
    roadEventState !== undefined && roadEventSnapshotApplies(roadEventFeed, roadEventState.snapshot)
      ? roadEventState
      : undefined;
  const roadEventSnapshot = roadEventCurrent?.snapshot;
  const roadEvents = roadEventCurrent?.view.events ?? NO_EVENTS;

  return {
    kelownaSafetyFacilities,
    kelownaTrafficCameras,
    roadEventFeedAvailable: provincialRegion !== undefined || legacyRegion !== undefined,
    roadEventNoFeedProvince,
    roadEventRefreshDelayed,
    roadEventSnapshot,
    roadEvents,
    safetyCameras,
    torontoSafetyCameras,
    trafficFlow,
    trafficFlowFailed,
  };
}
