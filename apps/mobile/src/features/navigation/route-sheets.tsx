import type {
  RouteAlternativeV2,
  RoutePreferences,
  RouteResponseV2,
  RouteTrafficSource,
  SearchResult,
} from '@navoss/contracts';
import { SymbolView } from 'expo-symbols';
import { Fragment, useRef } from 'react';
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import { routePreviewSheetDetents, type ScreenMetrics } from '@/features/map/overlay-layout';
import {
  formatArrivalTime,
  formatDistance,
  formatDuration,
  formatTrafficDelay,
  routeChoiceAccessibilityLabel,
  routeTrafficLabel,
  routeViaLabel,
} from '@/features/navigation/route-progress';
import {
  NO_GPS_PREVIEW_NOTICE,
  routePreviewPrimaryAction,
} from '@/features/navigation/route-preview-action';
import type { RouteError, RouteSource } from '@/features/navigation/route-ui-state';
import { OFFLINE_ROUTE_SOURCE } from '@/features/offline/offline-copy';
import type { VehicleStyle } from '@/features/navigation/vehicle-puck';
import { IS_ANDROID } from '@/lib/device-copy';
import { useMinuteClock } from '@/lib/use-minute-clock';
import { createThemedStyles, radius, space, typography, useTheme } from '@/theme';
import { readoutFocusProps } from '@/ui/focus';
import { Banner } from '@/ui/banner';
import { Button } from '@/ui/button';
import { Chip } from '@/ui/chip';
import { ListRow } from '@/ui/list-row';
import { PressableScale, type PressableScaleProps } from '@/ui/pressable-scale';
import { type SegmentOption, SegmentedControl } from '@/ui/segmented-control';
import { BottomSheet, BottomSheetScrollView } from '@/ui/sheet/bottom-sheet';
import { SectionTitle, SheetHeader } from '@/ui/sheet/sheet-header';
import { StateView } from '@/ui/state-view';

interface RoutePlanningSheetProps {
  bottomInset: number;
  destination: SearchResult;
  /** Why the route could not be planned; undefined while it is being calculated. */
  failure?: RouteError;
  onCancel: () => void;
  /**
   * Opens the start-place picker when the device's location could not start the route. Only the
   * Android build passes it (handhelds without a GPS radio); iOS keeps its own sheet.
   */
  onChooseStart?: () => void;
  onPreviewSupportedRoute: () => void;
  onRetry: () => void;
  position: SharedValue<number>;
}

/** Shown while a route is being calculated, and when it could not be. */
export function RoutePlanningSheet({
  bottomInset,
  destination,
  failure,
  onCancel,
  onChooseStart,
  onPreviewSupportedRoute,
  onRetry,
  position,
}: RoutePlanningSheetProps) {
  const styles = useStyles();
  const failed = failure !== undefined;
  const refused = failure?.refusalTitle !== undefined;

  return (
    <BottomSheet accessibilityLabel="Route planning" detents={['content']} position={position}>
      <View style={{ paddingBottom: Math.max(bottomInset, space.lg) }}>
        <SheetHeader
          closeLabel="Cancel route"
          eyebrow={failed ? 'Route unavailable' : 'Finding the best route'}
          onClose={onCancel}
          title={destination.name}
        />
        {failed ? (
          <View style={styles.planningBody}>
            <Banner
              announce
              message={failure.message}
              title={failure.refusalTitle}
              tone={refused ? 'warning' : 'danger'}
            />
            {refused ? (
              <View style={styles.planningActions}>
                <Button
                  accessibilityHint="Closes this route so you can search for another place"
                  focusKey="route-refused"
                  icon={{ android: 'search', ios: 'magnifyingglass' }}
                  label="Choose another destination"
                  onPress={onCancel}
                />
              </View>
            ) : (
              <View style={styles.planningActions}>
                <Button
                  accessibilityLabel="Retry route"
                  focusKey="route-failed"
                  icon={{ android: 'refresh', ios: 'arrow.clockwise' }}
                  label="Retry"
                  onPress={onRetry}
                />
                {failure.originUnavailable === true && onChooseStart !== undefined ? (
                  <Button
                    accessibilityHint="Plans this trip from a place you choose so you can see the route. It cannot be started."
                    icon={{ android: 'trip_origin', ios: 'mappin.and.ellipse' }}
                    label="Choose a start"
                    onPress={onChooseStart}
                    variant="tonal"
                  />
                ) : (
                  <Button
                    accessibilityHint="Plans this trip from Calgary Tower so you can see the route. It cannot be started."
                    icon={{ android: 'map', ios: 'map.fill' }}
                    label="Preview a supported route"
                    onPress={onPreviewSupportedRoute}
                    variant="tonal"
                  />
                )}
              </View>
            )}
          </View>
        ) : (
          <StateView
            style={styles.planningState}
            title="Finding a route to your destination"
            visual="loading"
          />
        )}
      </View>
    </BottomSheet>
  );
}

function RouteChoiceCard({
  onLayout,
  onSelect,
  route,
  selected,
  trafficSource,
}: {
  onLayout?: PressableScaleProps['onLayout'];
  onSelect: () => void;
  route: RouteAlternativeV2;
  selected: boolean;
  trafficSource: RouteTrafficSource | undefined;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const trafficDelay = formatTrafficDelay(route.traffic?.delaySeconds ?? 0);
  const viaLabel = routeViaLabel(route);
  const detail = `${route.label === 'fastest' ? 'Fastest · ' : ''}${formatDistance(route.distanceMeters)}${trafficDelay === undefined ? '' : ` · ${trafficDelay}`}`;

  return (
    <PressableScale
      accessibilityLabel={routeChoiceAccessibilityLabel(route, trafficSource)}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onLayout={onLayout}
      onPress={onSelect}
      pressedScale={0.98}
      style={[styles.routeChoice, selected && styles.routeChoiceSelected]}
    >
      <View style={styles.routeChoiceHeading}>
        <Text
          maxFontSizeMultiplier={1.3}
          style={[styles.routeChoiceEta, selected && styles.routeChoiceEtaSelected]}
        >
          {formatDuration(route.durationSeconds)}
        </Text>
        {selected && (
          <SymbolView
            name={{ android: 'check_circle', ios: 'checkmark.circle.fill' }}
            size={18}
            tintColor={colors.primaryText}
          />
        )}
      </View>
      {/* Two lines rather than "+4 min…": at large text the delay keeps the word that says what
          the minutes are. */}
      <Text maxFontSizeMultiplier={1.3} numberOfLines={2} style={styles.routeChoiceMeta}>
        {detail}
      </Text>
      <Text maxFontSizeMultiplier={1.3} numberOfLines={2} style={styles.routeChoiceVia}>
        {viaLabel}
      </Text>
    </PressableScale>
  );
}

const AVOIDANCES = [
  ['avoidHighways', 'Highways', { android: 'alt_route', ios: 'road.lanes' }],
  ['avoidTolls', 'Tolls', { android: 'toll', ios: 'dollarsign.circle.fill' }],
  ['avoidFerries', 'Ferries', { android: 'directions_boat', ios: 'ferry.fill' }],
  ['avoidUnpaved', 'Unpaved', { android: 'landscape', ios: 'mountain.2.fill' }],
] as const;

const VEHICLE_OPTIONS: readonly SegmentOption<VehicleStyle>[] = [
  { accessibilityLabel: 'Use arrow navigation marker', label: 'Arrow', value: 'arrow' },
  { accessibilityLabel: 'Use car navigation marker', label: 'Car', value: 'car' },
];

interface RoutePreviewSheetProps {
  destination: SearchResult;
  /** Detent to open at. Re-planning remounts this sheet; it reopens where the driver left it. */
  initialDetent?: number;
  metrics: ScreenMetrics;
  onCancel: () => void;
  onDetentChange?: (index: number) => void;
  /** Android, where no location provider can follow a drive (and development builds). */
  onSimulateDrive?: () => void;
  /** Android only: no location provider exists, so a chosen start can only be simulated. */
  deviceHasNoGps?: boolean;
  onEditStops: () => void;
  onSelectRoute: (route: RouteAlternativeV2) => void;
  onStart: () => void;
  onToggleRoutePreference: (preference: keyof RoutePreferences) => void;
  onUseCurrentLocation: () => void;
  onVehicleStyleChange: (vehicleStyle: VehicleStyle) => void;
  position: SharedValue<number>;
  /** Set when the route was planned from a fixed demo origin rather than the driver's location. */
  previewOriginLabel?: string;
  routePreferences: RoutePreferences;
  routeSource?: RouteSource;
  routes: RouteAlternativeV2[];
  selectedRoute: RouteAlternativeV2;
  vehicleStyle: VehicleStyle;
  waypoints: SearchResult[];
}

/**
 * Route preview. The lowest detent is the decision (arrival, distance, Start); the detent it
 * opens to adds the alternatives and stops; dragging further reveals avoidances and the
 * navigation marker. Traffic is stated as it is (`routeTrafficLabel`): "No live traffic" unless
 * the routing source provides it, and community or City of Calgary traffic credited to its source
 * only on a route it measured.
 */
export function RoutePreviewSheet({
  destination,
  deviceHasNoGps = false,
  initialDetent,
  metrics,
  onCancel,
  onDetentChange,
  onEditStops,
  onSelectRoute,
  onSimulateDrive,
  onStart,
  onToggleRoutePreference,
  onUseCurrentLocation,
  onVehicleStyleChange,
  position,
  previewOriginLabel,
  routePreferences,
  routeSource,
  routes,
  selectedRoute,
  vehicleStyle,
  waypoints,
}: RoutePreviewSheetProps) {
  const styles = useStyles();
  // Re-measured when Dynamic Type changes while the sheet is open (see AppTabBar). Everything the
  // driver chose here (route, avoidances, marker, stops) is held by the controller, so remounting
  // the sheet's contents loses nothing.
  const { fontScale } = useWindowDimensions();
  const remeasure = String(fontScale);
  // The selected card is scrolled into view where it is laid out: when the sheet opens, and when
  // it is re-measured after a text-size change, never when the driver selects another card.
  const routeChoices = useRef<ScrollView>(null);
  const demoOrigin = previewOriginLabel !== undefined;
  const primaryAction = routePreviewPrimaryAction({
    chosenStart: demoOrigin,
    deviceHasNoGps,
    isAndroid: IS_ANDROID,
    simulateDriveAvailable: onSimulateDrive !== undefined,
  });
  const detents = routePreviewSheetDetents(metrics, { demoOrigin });
  const trafficStatus = routeTrafficLabel(
    routeSource?.id === OFFLINE_ROUTE_SOURCE.id ? undefined : routeSource,
    selectedRoute,
  );
  const now = useMinuteClock(selectedRoute.id);

  return (
    <BottomSheet
      accessibilityLabel="Route preview"
      detents={detents.values}
      initialDetent={initialDetent ?? detents.initial}
      onDetentChange={onDetentChange}
      position={position}
    >
      <SheetHeader
        key={`header-${remeasure}`}
        closeLabel="Cancel route"
        eyebrow="Route preview"
        onClose={onCancel}
        title={destination.name}
      />
      <View key={`summary-${remeasure}`} style={styles.summary}>
        <View style={styles.summaryCopy}>
          <Text
            maxFontSizeMultiplier={1.3}
            adjustsFontSizeToFit
            numberOfLines={1}
            style={styles.eta}
          >
            {formatDuration(selectedRoute.durationSeconds)}
          </Text>
          {/* Two lines rather than "arrive 1:4…" when a wide button shares the row; three on
              Android, whose clock adds "p.m." and whose side panel is narrower than a phone. */}
          <Text
            maxFontSizeMultiplier={1.3}
            numberOfLines={IS_ANDROID ? 3 : 2}
            style={styles.arrival}
          >
            {formatDistance(selectedRoute.distanceMeters)} · arrive{' '}
            {formatArrivalTime(selectedRoute.durationSeconds, now)}
          </Text>
        </View>
        {primaryAction === 'simulate-drive' && onSimulateDrive !== undefined ? (
          <Button
            accessibilityHint="Drives this route on the map with spoken guidance, without GPS. Your location is not used."
            focusKey="preview:simulate-drive"
            icon={{ android: 'play_arrow', ios: 'play.fill' }}
            label="Simulate drive"
            onPress={onSimulateDrive}
            size="driving"
          />
        ) : primaryAction === 'use-my-location' ? (
          <Button
            accessibilityLabel="Use my location for navigation"
            focusKey="preview:use-my-location"
            icon={{ android: 'my_location', ios: 'location.fill' }}
            label="Use my location"
            onPress={onUseCurrentLocation}
            size="driving"
          />
        ) : primaryAction === 'start' ? (
          <Button
            accessibilityLabel="Start navigation"
            focusKey="preview:start"
            icon={{ android: 'navigation', ios: 'location.north.fill' }}
            label="Start"
            onPress={onStart}
            size="driving"
            style={styles.startButton}
          />
        ) : null}
      </View>

      <BottomSheetScrollView
        contentContainerStyle={[
          styles.previewContent,
          { paddingBottom: metrics.bottomInset + space.xl },
        ]}
      >
        <Fragment key={remeasure}>
          {demoOrigin && (
            <View
              accessibilityLabel={`Preview starts at ${previewOriginLabel}`}
              accessible
              {...readoutFocusProps(Platform.OS)}
              style={styles.inset}
            >
              <Banner
                message={`Preview starts at ${previewOriginLabel}. Live guidance always uses your real location.`}
              />
            </View>
          )}
          {(primaryAction === 'simulate-drive' || primaryAction === 'none') && (
            <View style={styles.inset}>
              <Text style={styles.quietNote}>{NO_GPS_PREVIEW_NOTICE}</Text>
            </View>
          )}
          {onSimulateDrive !== undefined && primaryAction !== 'simulate-drive' && (
            <View style={styles.inset}>
              <Button
                accessibilityHint="Drives this route on the map with spoken guidance, without GPS. Your location is not used."
                icon={{ android: 'play_arrow', ios: 'play.fill' }}
                label="Simulate drive"
                onPress={onSimulateDrive}
                variant="tonal"
              />
            </View>
          )}
          <ScrollView
            contentContainerStyle={styles.routeChoices}
            horizontal
            ref={routeChoices}
            showsHorizontalScrollIndicator={false}
          >
            {routes.map((route) => (
              <RouteChoiceCard
                key={route.id}
                onLayout={
                  route.id === selectedRoute.id
                    ? (event) => {
                        routeChoices.current?.scrollTo({
                          animated: false,
                          x: Math.max(0, event.nativeEvent.layout.x - space.lg),
                        });
                      }
                    : undefined
                }
                onSelect={() => {
                  onSelectRoute(route);
                }}
                route={route}
                selected={route.id === selectedRoute.id}
                trafficSource={
                  routeSource?.id === OFFLINE_ROUTE_SOURCE.id
                    ? undefined
                    : routeSource?.trafficSource
                }
              />
            ))}
          </ScrollView>

          {/* Each on its own full-width line, so neither the routing credit nor the traffic line
            is squeezed or cut off by the other, at any text size. */}
          <View style={styles.sourceRow}>
            <Text maxFontSizeMultiplier={1.3} style={styles.trafficText}>
              {trafficStatus}
            </Text>
            <Text maxFontSizeMultiplier={1.3} style={styles.sourceText}>
              {routeSource?.attribution ?? 'Routing source unavailable'}
            </Text>
          </View>

          <View style={styles.inset}>
            <View style={styles.card}>
              <ListRow
                accessibilityLabel="Edit route stops"
                icon={{
                  android: 'alt_route',
                  ios: 'point.bottomleft.forward.to.point.topright.scurvepath',
                }}
                onPress={onEditStops}
                title={
                  waypoints.length === 0
                    ? 'Add or edit stops'
                    : `${String(waypoints.length)} ${waypoints.length === 1 ? 'stop' : 'stops'} · Edit order`
                }
                trailing="chevron"
              />
            </View>
          </View>

          <View style={styles.section}>
            <View style={styles.inset}>
              <SectionTitle>Avoid</SectionTitle>
            </View>
            <ScrollView
              contentContainerStyle={styles.avoidances}
              horizontal
              showsHorizontalScrollIndicator={false}
            >
              {AVOIDANCES.map(([preference, label, icon]) => (
                <Chip
                  accessibilityLabel={`Avoid ${label.toLowerCase()}`}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: routePreferences[preference] }}
                  icon={icon}
                  key={preference}
                  label={label}
                  onPress={() => {
                    onToggleRoutePreference(preference);
                  }}
                  selected={routePreferences[preference]}
                />
              ))}
            </ScrollView>
          </View>

          <View style={[styles.section, styles.inset]}>
            <SectionTitle>Navigation marker</SectionTitle>
            <SegmentedControl
              accessibilityLabel="Navigation marker"
              onChange={onVehicleStyleChange}
              options={VEHICLE_OPTIONS}
              value={vehicleStyle}
            />
          </View>
        </Fragment>
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

const useStyles = createThemedStyles(({ colors }) =>
  StyleSheet.create({
    arrival: { ...typography.callout, color: colors.textSecondary },
    avoidances: { gap: space.sm, paddingHorizontal: space.lg },
    card: {
      backgroundColor: colors.surfaceSunken,
      borderCurve: 'continuous',
      borderRadius: radius.lg,
      padding: space.xs,
    },
    eta: { ...typography.largeTitle, color: colors.primaryText, fontVariant: ['tabular-nums'] },
    inset: { marginHorizontal: space.lg },
    planningActions: { gap: space.sm },
    planningBody: { gap: space.lg, paddingHorizontal: space.lg },
    planningState: { paddingHorizontal: space.lg },
    previewContent: { gap: space.lg },
    quietNote: { ...typography.footnote, color: colors.textSecondary },
    routeChoice: {
      backgroundColor: colors.surfaceSunken,
      borderColor: 'transparent',
      borderCurve: 'continuous',
      borderRadius: radius.lg,
      borderWidth: 2,
      gap: 2,
      minHeight: 104,
      padding: space.md,
      width: 232,
    },
    routeChoiceEta: { ...typography.title2, color: colors.text, fontVariant: ['tabular-nums'] },
    routeChoiceEtaSelected: { color: colors.primaryText },
    routeChoiceHeading: {
      alignItems: 'center',
      flexDirection: 'row',
      justifyContent: 'space-between',
    },
    routeChoiceMeta: { ...typography.footnoteStrong, color: colors.text },
    routeChoiceSelected: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
    routeChoiceVia: { ...typography.footnote, color: colors.textSecondary },
    routeChoices: { gap: space.sm, paddingHorizontal: space.lg },
    section: { gap: space.sm },
    sourceRow: { gap: space.xs, paddingHorizontal: space.lg },
    sourceText: { ...typography.caption, color: colors.textTertiary },
    startButton: { minWidth: 148 },
    summary: {
      alignItems: 'center',
      flexDirection: 'row',
      gap: space.md,
      paddingBottom: space.lg,
      paddingHorizontal: space.lg,
    },
    summaryCopy: { flex: 1, gap: 2 },
    trafficText: { ...typography.caption, color: colors.textSecondary },
  }),
);
