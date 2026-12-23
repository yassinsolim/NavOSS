# CarPlay Navigation Architecture

Status: Apple-approved, full tester flow implemented, physical validation gated

## Decision

NavOSS will support CarPlay as native scenes inside the existing iPhone app. It will not ship a separate CarPlay app or render the phone's React Native tree onto the vehicle display.

The implementation will use:

- Apple's CarPlay framework for all vehicle controls and overlays.
- A native MapLibre map view for the base map in each CarPlay-owned window.
- A native `NavOSSNavigation` service as the single source of the selected route, matched location, maneuver, reroute, arrival, and speech state.
- The same normalized route model and NavOSS API used by the phone experience.
- React Native as a consumer of native navigation state, not as the owner of a CarPlay session.

This preserves one route and one navigation session across the phone, the main CarPlay display, CarPlay Dashboard, and, where the vehicle offers one, the instrument cluster or head-up display.

## External Gate

CarPlay navigation is a managed Apple capability. The app needs the Boolean entitlement:

```xml
<key>com.apple.developer.carplay-maps</key>
<true/>
```

Apple approved the CarPlay Navigation App capability for the explicit App ID `org.navoss.mobile` on 2026-07-21. The Developer portal now exposes `com.apple.developer.carplay-maps` for Development, Ad Hoc, and App Store Connect provisioning.

The approved capability removes the entitlement blocker, not the field-validation gate. A dedicated
build can continue an active phone route onto the main CarPlay display with a native route line,
`CPNavigationSession`, maneuvers, travel estimates, arrival, reconnect state, and vehicle-side
cancellation. During active CarPlay guidance, the phone shows a compact next-maneuver card and a
scrollable list of remaining maneuvers. The live first distance follows native progress; later
distances describe the legs leading to those maneuvers. Instructions wrap without hiding the road
name. At standard text sizes, ETA, destination, and End remain outside the scrolling list. At
accessibility text sizes, the header, full-width maneuver cards, and untruncated trip summary scroll
together so they cannot squeeze the directions viewport away; a full-width End remains fixed below.
Arrival exposes Done with the same layout rules.

Connecting CarPlay while idle, loading, viewing a preview, or handling a route error preserves the
phone's interactive map and its search, Retry, Cancel, and Start controls. Those planning states are
not discarded on connect. A connected active trip whose maneuver is not yet resolved instead shows
an explicit waiting state with End; it does not claim the app is idle or trap the user without an
exit. End and confirmed arrival return to the appropriate actionable phone surface.

The native navigation service now owns active Core Location updates, map matching, maneuver progression, spoken guidance, background continuation, rerouting, arrival, and transient active-route recovery. CarPlay search uses the private NavOSS API, previews route alternatives with approved templates, and starts navigation without phone interaction. A Dashboard scene renders the shared route and guidance state without creating a second navigation session, with Go and Voice shortcuts that activate the main CarPlay scene. Apple decides which navigation app occupies the Dashboard tile; Voice opens NavOSS search and is not a custom Siri speech recognizer. Instrument-cluster rendering and maneuver metadata are implemented; real-vehicle Dashboard and cluster validation remain incomplete. Normal production builds remain unchanged; the dedicated `production-carplay` profile enables the scenes, entitlement, native API URL, and location background mode for controlled testing.

### Maps capability decision

Do not enable the separate `com.apple.developer.maps` capability shown as **Maps** in the Developer portal. Apple documents that entitlement as deprecated, available only for macOS 10.9 through 10.11, and no longer required for using Maps. It does not connect NavOSS to the Apple Maps app and is unrelated to the CarPlay Navigation App entitlement.

MapKit is a framework that can embed Apple map imagery, annotations, search, and other location features in an app. Modern iOS MapKit use does not require `com.apple.developer.maps`. NavOSS currently uses MapLibre and OpenFreeMap on the phone and in its native CarPlay spike, so enabling the deprecated Maps entitlement provides no benefit. Any future MapKit or Apple Maps URL integration should be evaluated as a separate product, data-source, privacy, and attribution decision.

## Why Foreground JavaScript Is Not Enough

NavOSS moved active navigation out of foreground JavaScript because a production navigation app needs native location processing and route matching:

- CarPlay must remain usable while the iPhone is locked and inaccessible.
- The phone and multiple CarPlay scenes may connect or disconnect independently.
- Guidance, rerouting, speech, and arrival must continue when the React Native UI is suspended.
- The displayed vehicle position should be map-matched while raw location remains available for off-route detection.
- CarPlay expects regular maneuver and travel-estimate updates from an active native navigation session.

The native navigation service now satisfies this ownership requirement; React installs a route only after explicit Start and consumes versioned native snapshots.

## Native Components

### Current continuation status

The entitlement-free native slice lives in `apps/mobile/modules/navoss-navigation`. It provides an autolinked iOS Expo module, deterministic Swift tests, route geometry ownership, course-aware and route-continuous segment scoring, raw and matched coordinates, route progress, horizontal-accuracy input, accuracy-aware off-route confirmation and recovery hysteresis, native reroute execution, spoken maneuver guidance, conservative endpoint arrival confirmation, transient active-route recovery, and typed snapshot events. The phone UI consumes versioned native state and uses its matched coordinate during active guidance. A sticky native `arrived` phase ends guidance and drives the phone completion panel.

The shared native trip store now accepts a validated route, destination, steps, and live guidance summaries from the phone. It owns CarPlay connection state and emits vehicle-side cancellation back to React Native. The main CarPlay scene observes this store, restores an active trip when the display reconnects, draws the route through MapLibre Native, starts `CPNavigationSession`, and updates structured maneuvers and travel estimates. The entitlement and scene remain build-time gated.

The main-display renderer consumes the same monotonic native route progress as the phone. During active guidance it removes travelled geometry, anchors the remaining route at the matched road position, renders the shared NavOSS vehicle arrow instead of a generic dot, follows matched course with a forward-biased tilted camera, and clears stale route or vehicle layers on arrival, cancellation, preview, and reconnect transitions. Route previews show the selected blue route, a grey-blue alternate, and the destination marker. The basemap restyles the Liberty and Dark OpenFreeMap styles for CarPlay.

Phone and CarPlay order route alternatives by the whole-minute duration shown to the driver,
then by shorter distance when those displayed durations tie, then by precise duration. The
underlying duration, geometry, and route identifier are unchanged. The Fastest label and relative
time descriptions still use the true lowest-duration route, independently of list position.
Both clients apply the presentation ordering to validated responses so the behavior does not
depend on a coordinated API deployment.

Normal builds omit the CarPlay scene and entitlement but retain active-navigation background location for phone guidance. Native location runs during active navigation, while CarPlay needs a current origin, and for as long as a CarPlay display is connected. When in Use authorization and iOS's visible background indicator are used; Always authorization is not requested. The current active route is stored only for operating-system recovery and erased on End or confirmed arrival.

A connected display, from either the template scene or the Dashboard scene alone, also holds a `CLBackgroundActivitySession`. Under When in Use authorization that session is what keeps location flowing after the phone's screen sleeps, and without it the CarPlay map froze until the phone was physically woken, since the driver's phone is normally locked in a pocket or cradle. TestFlight build 70 verified on a real car that the design's prior assumption — that the session is process-wide and also keeps MapLibre's own location manager delivering — does not hold: the idle map still opened on its hard-coded Calgary default and never moved. `NavOSSCarPlayMapViewController` therefore owns `NavOSSCarPlayLocationManager`, a `CLLocationManager` configured with `allowsBackgroundLocationUpdates`, independently of whatever keeps any other manager's session alive. Since free drive (see Driving map) it no longer feeds MapLibre's user-location dot (`showsUserLocation` is always off); its fixes and compass headings drive the NavOSS vehicle marker directly, and it keeps running during guidance so a fresh fix and the last course are ready when a trip ends. The main scene's `didConnect` also starts `setCarPlayConnected` before the first `recenter()`, which previously ran first and found no cached fix from either source. Publishing a position through the shared trip store instead would still be actively harmful: every fix posts a state change whose no-trip branch cancels in-flight route planning and hides trip previews. Idle phone use deliberately holds no session: the map is not visible then, so it would cost battery and show the background indicator for nothing. The accepted cost is that a connected CarPlay session holds navigation-grade location for its whole duration, including while the driver is using another app on the head unit.

### CarPlay Dashboard scene

`NavOSSCarPlayDashboardSceneDelegate` conforms to `CPTemplateApplicationDashboardSceneDelegate` and installs a separate MapLibre view in the Dashboard-owned window. It observes the shared trip and preference stores and renders route progress without starting another `CPNavigationSession`. While idle, its own map requests user location immediately so the Dashboard does not depend on opening the main CarPlay scene first. Go and Voice stage a one-shot action, activate the `.carTemplateApplication` scene role explicitly on iOS 17 and later, and drain the action only after that scene has an interface controller; Go opens Places and Voice opens Search. This prevents cold-start scene ordering from silently dropping either shortcut. Disconnect removes observers and deactivates the map view. Dashboard availability and tile selection remain controlled by CarPlay, not NavOSS.

### Navigation service

`NavOSSNavigation` owns after explicit Start:

- The selected route. Route alternatives remain preview state until one is selected.
- Raw and map-matched location.
- Current route segment and remaining geometry.
- Current and upcoming maneuvers.
- ETA, remaining time, and remaining distance.
- Off-route confidence, reroute state, and arrival state.
- Speech and audio-session coordination.
- A replay location provider for deterministic tests.

The service exposes typed snapshots and events to both Swift scene delegates and the React Native TurboModule adapter.

The trip logic itself is platform-neutral and lives in the core as `NavigationEngine` (`ios/Core/NavigationEngine.swift`): starting, restoring and clearing a trip, what a fix publishes and in which order (camera, speeding and road-report alerts, then the maneuver prompt), reroute consent and requests, the one-second clock's work, the safety-camera fetch and progress checkpoints. `NavOSSNavigationService` is its host on iOS and keeps what only iOS has: Core Location, the CarPlay trip store and leases, the timer, speech rendering and playback, and the audio session. An Android host supplies the same effects through `NavigationEngineHost`.

Threading: the engine may be entered from any thread and guards all its state with one recursive lock, which the service shares for its own location state. Host callbacks named `...Locked` run with that lock held and only read; every other effect runs after the lock is released, in a fixed order, and carries the navigation generation it was issued for. Each start, installed route and clear advances the generation; a published update, a reroute result, queued speech, and a clock or location change are dropped when the generation (and for reroutes the request, trip and off-route state) they belong to is no longer current.

### Main CarPlay scene

`NavOSSCarPlaySceneDelegate` conforms to `CPTemplateApplicationSceneDelegate` and handles the navigation-specific connection method that supplies both `CPInterfaceController` and `CPWindow`.

On connection it will:

1. Retain the interface controller and window for the session lifetime.
2. Install a native MapLibre view controller as the window's root view controller.
3. Draw only map content in that window.
4. Set `CPMapTemplate` as the root template.
5. Configure approved map controls and navigation actions.
6. Subscribe to `NavOSSNavigation` snapshots.

Apple does not permit arbitrary controls or React Native overlays in the base map view. Alerts, buttons, lists, search, trip previews, and guidance use CarPlay templates.

### Dashboard scene

`NavOSSCarPlayDashboardSceneDelegate` conforms to `CPTemplateApplicationDashboardSceneDelegate` and renders a second native MapLibre view into the dashboard window.

The scene manifest includes `CPSupportsDashboardNavigationScene`,
`CPTemplateApplicationDashboardSceneSessionRoleApplication`, and the Dashboard scene delegate.
While navigating, Dashboard receives the same matched location, route, and camera state as the
main display. When idle, it exposes the Go and Voice shortcuts allowed by `CPDashboardController`.

CarPlay owns Dashboard navigation-widget selection. NavOSS cannot declare itself the default or
force its Dashboard scene to connect, but it must advertise Dashboard navigation eligibility. A
route-choice preview is not active navigation: Apple calls
`selectedPreviewFor` while the sheet is visible, and NavOSS starts `CPNavigationSession` only after
the user taps Go and CarPlay calls `startedTrip`. Returning Home before Go can therefore leave the
previous navigation app in the widget. During an active NavOSS trip, CarPlay may promote NavOSS to
the navigation widget. iOS does not expose the region-limited default Navigation setting in Canada.

### Instrument cluster and HUD

Two separate mechanisms reach a vehicle's cluster or head-up display, and NavOSS uses both through
public API under the existing `com.apple.developer.carplay-maps` entitlement:

- **Navigation metadata.** The main scene adds every route maneuver to its `CPNavigationSession`
  when guidance starts (`addManeuvers`, iOS 17.4+), with `maneuverType`, `junctionType`,
  geometry-measured `junctionExitAngle`, `trafficSide`, road-following names, highway exit labels
  when the route supplies them, `currentRoadNameVariants`, speed-aware `maneuverState`, and
  per-maneuver and trip `CPTravelEstimates`. Lane guidance is added with `addLaneGuidances` and
  linked to its maneuver on iOS 18+, only when the route carries lanes. The vehicle renders this
  metadata itself; NavOSS draws nothing for it.
- **Cluster map.** `NavOSSCarPlayInstrumentClusterSceneDelegate` implements
  `CPTemplateApplicationInstrumentClusterSceneDelegate` (iOS 15.4+). The plugin registers the
  `CPTemplateApplicationInstrumentClusterSceneSessionRoleApplication` configuration and sets
  `CPSupportsInstrumentClusterNavigationScene`. When the car connects a cluster window, NavOSS
  installs its own map view controller showing the shared route, vehicle, and maneuver arrow. It
  handles the car's zoom controls, follows `contentStyle`, hides its own speed badge because the
  cluster already has a speedometer, and draws the speed-limit sign only while the vehicle's cluster
  speed-limit setting is not Disabled.

Whether a cluster or HUD connects is the vehicle's decision; most CarPlay systems have neither, and
Xcode's Simulator cannot show one. Apple's separate CarPlay Simulator app can. CarPlay Ultra is a
vehicle and system integration that NavOSS cannot reproduce. It participates only through these
framework surfaces.

## User Flows

### Google Maps and Waze comparison

Physical phone comparisons and the live wireless CarPlay session show that NavOSS now has the
essential Apple navigation lifecycle, but not yet the information density or data breadth of mature
navigation products. The comparison is used to prioritize driving decisions, not to copy branded
UI or bypass CarPlay templates.

NavOSS matches the core interaction contract with native search, route alternatives, Start/End,
remaining-route trimming, matched heading, maneuver estimates, rerouting, arrival, and reconnect
continuity. The driving map also provides follow and full-route overview modes, adaptive camera
distance near maneuvers, guidance mute, automatic light/dark styles, and reduced map clutter.
Persistent zoom controls remain available only while idle or previewing; active guidance reserves
its three map buttons for sound, report, and overview/follow.

The **Trip** screen exposes Add stop and View routes without replacing guidance immediately. Both
flows calculate alternatives from the current position, preserve route preferences and unvisited
waypoints, and keep the original trip active until the driver confirms **Go**. Cancel restores the
unchanged active trip.

Search, recenter, and Settings are direct map controls while idle or parked. Settings persists
Automatic, Light, or Dark map appearance, North up or Heading up orientation, avoid-highways/tolls/
ferries/unpaved route preferences, and one of three audio modes: All guidance speaks maneuvers and
camera alerts; Alerts only suppresses maneuver speech but keeps camera alerts; Muted suppresses
both. During guidance End is in the navigation bar and Trip list, while reporting has a map button.

Phone and CarPlay controls read the same native preference store and receive local change events.
Future-route defaults remain separate from the preferences captured by an already active trip.

CarPlay voice search starts only from its microphone control. Microphone and Speech Recognition
permission prompts appear on the iPhone; approval is not a guarantee that an on-device recognizer
or vehicle input route is available. Recording requires an available on-device recognizer and never
falls back to cloud recognition. Transient recording-start failures have a short bounded retry;
permanent failures retain an actionable error. Recording uses the `.record` category in the
`.default` mode. `.measurement` was dropped because it turns off the system's gain control and noise
suppression, which a car microphone needs over road noise. After activation, NavOSS explicitly
prefers the car's `CarAudio` input, then a Bluetooth hands-free microphone, then a headset, then the
iPhone. Every voice failure opens a list with **Try voice search again**, **Type a destination**,
and **Home, Work, and recents**, so a phone without an on-device English recognizer still reaches a
destination. A recognized query opens its results list immediately in a searching state and fills
it in place.

### Siri

`NavigateWithNavOSSIntent` (App Intents, iOS 16+) and the `NavOSSAppShortcuts` provider support
"Navigate to _place_ with NavOSS", "Take me to _place_ with NavOSS", and "Navigate with NavOSS",
which asks "Where to?". Places resolve from Home, Work, saved places, and recents first. Other
names go to the NavOSS search API near the current position. When CarPlay is connected, the intent
shows routes to the place on the car screen. It brings the main CarPlay scene forward if needed and
replaces nothing until the driver taps Go. During a trip it offers the place as a new destination.
Without CarPlay, Siri replies that CarPlay is needed and does not open the phone UI. Limits:

- Siri itself, not NavOSS, processes the spoken phrase.
- App Shortcut phrases can match free-form place names only through the entity query.
- Apple Maps-style "Navigate to X" without "with NavOSS" goes to the user's default navigation app.
  Third-party apps cannot claim that phrase.
- The intent ships only in CarPlay-enabled builds, because the plugin copies it with the CarPlay
  sources.

CarPlay reports use the same eight safety-oriented labels as the phone. During guidance the Report
map button opens an eight-tile grid, and one more tap saves the report and returns to the map with
a three-second confirmation. When the server's shared reports are live (`features.communityReports`)
and the phone can attest, the tap submits through the native community client
(`NavOSSCommunityService`, docs/architecture/community-reports.md) and the confirmation says it was
sent; a failure says why in one line. Otherwise the report stays a bounded private draft with
precise coordinate, creation time, and two-hour expiry, as before. No police/checkpoint option or
free text exists.

During guidance the community service keeps the reports on the route ahead fetched and publishes
them to `NavOSSCarPlayMapAlertStore` (source `communityReports`; the camera monitor publishes under
`cameras`, so neither clears the other). A report ahead gets a short banner (and, with **Spoken road
reports** on and alerts allowed by the sound mode, a short spoken alert). After a report is passed,
never near a maneuver and never stacked over another alert, a `CPNavigationAlert` asks "Still
there?" with **Still there** and **Not there**; letting it time out sends nothing. **Settings ▸
Community** holds **Share traffic speeds** (off by default; shared with the phone) and **Spoken road
reports**.

Each of these inputs is optional and renders nothing while absent:

- `NavOSSCarPlayTrip.congestion: [NavOSSCarPlayCongestionLevel]?` (one level per geometry segment)
  colours slow, heavy, and stopped stretches of the remaining route;
- `NavOSSCarPlayMapAlertStore.shared.publish([NavOSSCarPlayMapAlert], source:)` draws camera and
  community-report markers;
- `NavOSSCarPlayRouteStep.lanes`, `maneuverModifier`, `roundaboutExit`, `exitNumber`, `signpost`,
  `signpostBranch`, `signpostToward`, `junctionName`, `currentRoadName`, `bearingBeforeDegrees`,
  and `bearingAfterDegrees` mirror the route contract's `/v2/routes` step enrichment and feed lane guidance, maneuver symbols, exit labels, and the current-road pill.

The remaining gaps are primarily data and platform capabilities:

- congestion and traffic delay appear only when a traffic source the client knows measured the
  route: community traffic (`trafficSource: navoss-community`, credited as "Traffic: NavOSS
  drivers") or The City of Calgary's main-road travel times (`calgary-travel-times`, which the
  native route client declares in `trafficSources`; credited as "Traffic: City of Calgary, main
  roads", never as live traffic). Either credit adds "· updated" and the source's last update
  when the server states it. Traffic from any other source id is dropped when the route is
  decoded; a restored trip keeps its source id. A server that rejects the declaration with its
  contract 400 is sent the request once more without it (origin heading and accuracy kept), and is
  not sent the declaration again until its `/v2/config` is fetched again (hourly), a declared
  request to it is answered, or the app restarts; a rejection whose request was sent before such
  a fetch or answer is not remembered. The
  client never derives congestion from flow tiles. Camera alerts and community reports publish map alerts;
- the native route client requests `/v2/routes` (discovered through `/v2/config`; a server that
  declares only `/v1/routes`, or answers 404, gets `/v1/routes`; a newly planned route outside the
  server's declared coverage is refused with "Outside NavOSS coverage") and decodes lanes, modifiers, exits, signposts, roundabout exits, bearings
  and the current road. Where a road has no such data (and always on a v1-only server), maneuver
  types and roundabout exits fall back to the instruction text and turn angles to route geometry.
  Lane data comes from OpenStreetMap `turn:lanes` tagging and is only as complete as the map;
- richer place imagery, ratings, entrances, and parking context require separately licensed data;
- Dashboard, cluster, HUD, and CarPlay Ultra surfaces remain vehicle-dependent and unvalidated on
  a real car.

NavOSS must not invent any of these signals. Until their source and quality gates exist, the
CarPlay experience should stay quieter than Google Maps or Waze rather than imply unavailable
traffic, lane, speed, or incident knowledge.

### Guidance audio

The audio session is live only while a prompt is audible. A CarPlay head unit treats a live
navigation session as "guidance is playing": music stays ducked and the volume knob adjusts
guidance instead of music. Builds 69, 70 and 85 were reported doing that between prompts.

What was measured on an iOS 26.5 simulator (the simulator has no audio-session server, so this is
the app's own calls and CoreAudio's log of its audio I/O, not ducking):

- `AVSpeechSynthesizer.speak` plays through an audio queue the synthesizer owns. It reported
  `didFinish`, the service deactivated the session at once and the call succeeded, and the queue
  went on running for 0.6 to 0.95 s, restarted for every buffer. Nothing deactivated again.
  Starting audio I/O on an inactive session activates it, so on a device the session is expected
  to come back live with no owner. That last step is inferred: it cannot be seen on a simulator.
- The synthesizer also calls `setActive(true)` on the app's session itself, from its own thread,
  whenever it starts a prompt, including one that is only rendered.

So prompts are rendered with `AVSpeechSynthesizer.write`, which starts no audio I/O, and played by
an `AVAudioPlayer` the service stops itself (`NavOSSGuidanceSpeechPlayer`). The order for a batch of
prompts is fixed by the pure `NavOSSGuidanceAudioLifecycle` (`ios/Core/GuidanceAudioLifecycle.swift`):

1. Render the prompt. The session is not activated for this, but the synthesizer activates it on
   its own, so the service first sets the inactive session to `.ambient`, whose activation neither
   ducks nor pauses other audio. That it changes nothing on a head unit is inferred.
2. When the audio is ready: set `.playback` / `.voicePrompt` with `.duckOthers` and
   `.interruptSpokenAudioAndMixWithOthers`, activate, play. Later prompts of the same batch render
   and play with the session held as it is.
3. When the player reports the last prompt finished: stop audio, then
   `setActive(false, .notifyOthersOnDeactivation)` in the same turn. The rendered audio ends with
   0.2 s of silence so the last syllable is out before that.
4. One second later, deactivate once more. The synthesizer's own activation is asynchronous and can
   land after a prompt that was cancelled straight away.

Every batch owes a release whether or not activation succeeded. A failed deactivation is retried
with a capped delay until it succeeds or a new prompt or recording takes the session; there is no
cutoff. Cancelling (End, Mute, arrival, a call or Siri interrupting) drops the prompts, stops audio
and releases. A player or a directly spoken prompt that never reports finished is bounded by its
length plus a grace period, and is stopped before the next prompt starts.

Render time, iOS 26.5 simulator, ten guidance-sized prompts (11 to 96 characters) over four
launches: 11 to 58 ms once the voice is loaded, also after 45 s without a prompt; 385 to 433 ms for
the first render after launch and 649 ms for the first after the simulator booted. Each render is
logged (`rendered ms=`), so a car shows its own numbers. From these:

- When a trip starts or is restored, the service renders one short utterance and discards it, so
  the voice is loaded before a prompt needs it. It plays nothing; the session, which the
  synthesizer activated as `.ambient`, is released when the render ends. A prompt that arrives
  first replaces the warm-up instead of waiting behind it. The warm-up may take 4 s. A trip that
  starts muted skips the warm-up but still gets rendering back; switching guidance on during a
  trip warms the voice then.
- A prompt's render may take 1 s: 17 times the slowest warm render seen and more than the coldest
  first render, and a delay one prompt can bear.
- A prompt that does not render in time is spoken through a synthesizer directly, that prompt
  only. After two renders in a row fail, the rest of the trip is spoken directly; the next trip
  renders again. On the direct path the release waits 1.5 s after `didFinish` (the synthesizer's
  queue ran on for 0.6 to 0.95 s), and the synthesizer that spoke is stopped and dropped with the
  batch, so its audio queue is disposed with the release instead of living as long as the app.
  This path keeps guidance audible; it depends on the synthesizer's timing and is the fallback
  only.

With the app in the background (a trip on the harness fixture route driven by
`simctl location start`, another app opened in front), five prompts rendered in 22 to 41 ms,
played and released as in the foreground. That is a simulator kept running by location updates,
not a locked phone on a head unit.

CarPlay voice search takes the session for recording itself. While it records, the lifecycle holds
the claim and a prompt is deferred; when capture ends the service deactivates, then speaks the
deferred prompt with its own activation. A deferred maneuver prompt is dropped if its maneuver was
passed during the capture, or if it starts with a distance ("In 1 kilometre, …") measured more than
3 s earlier; the next prompt for that maneuver still follows.

To check in a car: connect the iPhone to a Mac, open Console, select the phone, and filter on
subsystem `org.navoss.mobile`, category `guidance-audio`. A trip start logs
`warm-up N rendered ms=…` and `deactivate ok reason=warm-up`. Each prompt logs
`prompt N rendered ms=… seconds=…`, `activate ok`, `prompt N finished`,
`deactivate ok reason=prompts-finished` and, a second later, `deactivate ok reason=confirmation`.
`ms` near or above 1000, `activate failed`, `deactivate failed` or `prompt N spoken directly` are
worth reporting. The lines carry no prompt text and no location.

### Destination search

- The Search grid puts Home, Work, Recents, and Saved first, then Gas, Coffee, Food, and Parking.
  Its navigation bar holds Categories, Keyboard, and Microphone, and Categories lists every nearby
  category.
- Typed search waits about 280 ms after the last keystroke before asking the API. A superseded
  keystroke receives the previous results instead of an empty list, and the keyboard's Search key
  opens the full result list.
- Category results open immediately in a searching state. They are ordered nearest first, and each
  row shows its straight-line distance and label. Empty, offline, and location-unavailable results
  each show a message and a way forward.
- Home or Work that is not set, and empty Recents or Saved lists, explain how to fill them and
  offer search instead of ending there.
- Keep result rows concise and do not direct a moving driver to finish setup on the phone.

### Route preview

- Convert normalized alternatives into `CPTrip` and `CPRouteChoice` objects.
- Use `CPMapTemplate.showRouteChoicesPreview` for route selection, with Go (new trip) or Use
  route (a change to the active trip), Routes, and Overview buttons.
- Draw selected and alternate route geometry in the native MapLibre view.
- Fit the selected route with NavOSS's Web Mercator calculation, reserving 66% of map width
  (at least 64 pt) for the route-choice sheet when present. Preview bounds grow by 25% on each side
  (at least 0.002 degrees); the preview zoom ceiling is 15.5 with the sheet, 16 otherwise.
- Mark both preview endpoints independently: green for the route origin and coral for the
  destination. Do not rely on the route stroke or MapLibre user-location layer to make either
  endpoint discoverable beneath CarPlay chrome.
- Include real duration, distance, and major-road summaries.
- Continue to state that live traffic is unavailable until a real traffic source exists.

### Driving map

- The follow camera is course-up, or north-up from Settings, with the vehicle 72% down the visible
  map. Speed sets the viewing distance: 280 m across when stopped, about 430 m at 60 km/h and
  710 m at 100 km/h, capped at 800 m. An approaching maneuver limits the span to 200 m plus 0.6
  times its distance, with a 240 m floor; a maneuver kilometres away does not widen the view.
  Pitch eases from 55° close in to 50° at the widest view. Distance, pitch, and heading ease toward
  their targets with frame-rate-independent time constants.
- **Free drive** (no destination, owner request on build 84): as soon as the map has a live fix it
  draws the same vehicle marker as guidance (the driver's Arrow or Car, its shadow and heading
  cone) and follows it with the guidance camera for "nothing coming up"
  (`navOSSCarPlayFreeDriveCameraTarget`: 280 m across and about 55° tilt when stopped, widening with
  speed), the vehicle 72% down the visible map, heading-up or north-up from Settings. Pressing Go
  therefore does not move the view. The tilt was kept because 3D buildings are hidden by the
  restyle and the tilted 2D streets read as a driving view on the 800 × 480 captures. Road widths
  and labels use the guidance sizes in this view; points of interest still follow the driver's
  setting.
- Free-drive direction (`navOSSCarPlayFreeDriveHeading`): the fix's GPS course at 9 km/h or more
  (and not rated worse than 45° by Core Location); the last such course while stopped or
  crawling, so a stopped car's wandering course never spins the arrow; the compass only before any
  course has been seen (it says how the phone faces); otherwise the non-directional marker, also after End or when the compass becomes invalid: a
  bearing guidance or an earlier compass reading left behind is dropped. It never
  defaults to north. The position must pass the route-origin rule (`navOSSNavigationRouteOrigin`:
  at most 15 s old, 100 m accurate); after 15 s without one the vehicle is hidden. A fix more than
  3 s after the previous one is drawn where it is rather than animated. Between fixes the render
  loop moves the vehicle in a straight line (there is no route to follow).
- MapLibre's own user-location dot is never shown. Without a live fix the idle map may centre on
  the navigation service's validated coordinate, flat at zoom 15.5, with no vehicle. A pan pauses
  following (the vehicle stays drawn and keeps moving) and Recenter resumes it; a route preview
  owns its camera until Recenter. On Go guidance takes over the drawn vehicle and glides it to the
  matched position; on End the free-drive vehicle continues from where guidance drew it. There is
  only ever one vehicle layer. The Dashboard and instrument-cluster scenes use the same map
  controller and so the same rule; the cluster's zoom controls scale the free-drive view as they
  do guidance. Reconnecting CarPlay starts a new map, so the arrow uses the compass again until
  the car moves.
- The render loop is bound to the car's screen and requests 60 fps (30 fps minimum). It keeps
  running until both the vehicle and the camera have settled, then stops until the next fix.
- During guidance the camera centres in the area beside CarPlay's guidance card, using the window's
  horizontal safe-area insets. It ignores the top inset, which changes whenever the navigation bar
  appears.
- The route is blue with a casing: `#2F7BF6` / `#1B4FB8` on light and `#5B9BFF` / `#0B2A6B`
  on dark. Travelled geometry is grey, alternates grey-blue, and real congestion colours draw on
  top when supplied. The destination is a coral dot.
- Within 1 km of the next maneuver, a white arrow with a dark outline is drawn on the road through
  the turn. It follows a roundabout's circulation to the exit.
- Road-name labels are enlarged by about 22% with a stronger halo during guidance and restored
  afterwards. Other POIs follow the driver's setting and hide during guidance; transit-stop POIs
  and 3D buildings are always hidden.
- The current-road pill sits below the vehicle at the bottom of the visible map, above attribution.
  It shows only while following and only when the route names the road. It can use the visible
  width less an 8 pt margin on each side; text scales to 80% before truncation.
- Current speed comes from valid Core Location speed in km/h. During guidance a compact unit at the
  map's top-right combines the posted limit and current speed (about 88 × 48 pt); without a limit
  it shows speed alone. The speed cell turns coral only when the navigation core reports `overLimit`.
  The core applies the driver's tolerance (0, 5, or 10 km/h over, set on CarPlay or the phone),
  confirms over two fixes, and adds a 3 km/h release margin. Unknown limits never warn. An optional
  spoken reminder is also the core's. The posted limit and current-road name come from the core's
  road context.
- The main-display speed unit anchors to the map content's top-right bounds, independently of
  transient template safe-area insets. It follows a real content resize but does not move when
  chrome appears or disappears. Dashboard rendering keeps its own safe-area behavior.
- Posted speed limits come from geometry-aligned Valhalla/OpenStreetMap `maxspeed` annotations.
  NavOSS selects the nearest matched route segment and hides the sign for unknown or unlimited
  values rather than inferring a limit from road class.
- In Automatic appearance the map follows the vehicle's suggested `contentStyle` (iOS 15.4+), which
  the car changes for night or headlights, before the window's own trait collection.
- The CarPlay compass ornament is hidden because heading-up guidance and the explicit overview/follow
  control already provide orientation without colliding with template controls.
- The vehicle is drawn with a continuous velocity (`NavOSSCarPlayVehicleMotion`): after each
  accepted GPS fix it carries on at that fix's speed, along the route in guidance or along the
  course in free drive, and the next fix corrects position and speed instead of restarting an
  animation. Only a real fix the matcher accepted, with a trustworthy speed, carries the vehicle on
  (`NavOSSCarPlayRunOn`); held, rejected, cached or clock-dead-reckoned publications place it but
  never drive it. The run-on is bounded: full speed for 1.3 s after the fix was taken (not
  published), easing to a stop within 0.7 s more, slower when the fixes show the car braking, never
  past the end of the route, through a turn of 30° or more not yet shown taken (a fix on the turn
  itself has not), past where the navigation core stops its own prediction before an unconfirmed
  maneuver, or backwards along the route. Run-on uses the speed the navigation core kept for the
  fix (none above its 45 m/s ceiling), and a fix stamped in the future (the clock was set back) is
  placed, not carried on. A fix reporting the car stopped stops the vehicle at once, and one rule
  holds it: it stays put while fresh stopped fixes wander within 4 m of it; a moving vehicle told
  it stopped further away is put there, and one drawn standing glides there; once a fresh stop
  has put it down, it moves only when two fresh stopped fixes in a row agree on a new place, and
  glides there. Each position says what it is (`NavOSSCarPlayPositionSource`, required of every publisher): a
  fix with the time it was taken, a held position (the matcher's held one, a dead-reckoned one, or
  anything whose capture time is unknown), or confirmed arrival. Only an observation (a fix taken
  in the last 2 s, not in the future) moves a standing vehicle or puts one anywhere at once: held,
  dead-reckoned, cached and future-dated positions never do, whatever speed they report, and a
  held stop only freezes the vehicle. None of them lets a moving vehicle go further than the last
  run-on allowed, including across a new route or a switch between free drive and guidance, and
  none moves it backwards or by a jump: a moving vehicle keeps its track and brakes within that
  bound, or, just after a new route or mode switch, brakes to a stop straight ahead. Arrival
  places the vehicle at the destination. Corrections more than 30 m away are put, not glided. Off
  the route, a fresh raw fix is glided to at its reported speed but not carried on, heading
  straight for it rather than carried past it by the speed the vehicle had. A republish of the
  same fix (same capture time; only the compass moved)
  does not change where the vehicle is going. The camera centres on the drawn vehicle, so it moves the same way.
- When Go arrives before a publishable GPS position, enter follow mode at the free-drive vehicle's
  live position, or at the selected route origin without one, and preserve that position across
  later nil-position snapshots. Replace it as soon as a real
  matched or raw location is published.
- Settings persist Automatic/Light/Dark appearance, All guidance/Alerts only/Muted audio, visible or
  hidden basemap points of interest, and Arrow/Car vehicle marker choices. Choosing a sound mode
  from the driving map's sound button returns straight to the map.

### Active guidance

- Seed the first active CarPlay position from the same fresh Core Location sample used to request
  routes, so tapping Go enters follow mode immediately instead of waiting for another GPS callback.
- Start a `CPNavigationSession` from the selected `CPTrip` and add every maneuver to it up front.
- Turn-card symbols come from maneuver kind and the exit angle measured from route geometry.
  Slight, normal, and sharp turns, keep and fork, ramps, U-turns, and roundabouts each look like the
  junction; roundabouts show circulation to the numbered exit. Symbols render at the car screen's
  scale: CarPlay measures their pixel size divided by that scale, so a 50 pt symbol rendered at a
  phone's 3× scale appeared as 75 pt on a 2× car screen, forcing a separate row and sometimes
  dropping the instruction.
- `navOSSCarPlayCardInstructionVariants` supplies glanceable "what to look for" text to the card,
  Dashboard, notifications, and lane guidance. Turns name the road; ramps, exits, and forks use the
  signpost branch, exit number first, adding "toward" only when useful. Roundabouts show exit and
  road; arrivals name the destination or the intermediate stop (falling back to Stop / Stop N).
  A signed direction of travel takes precedence over an address quadrant. Without structured sign
  fields, v1 and on-device steps conservatively recover the exit and target from the provider text;
  unnamed maneuvers use a short action. Abbreviated variants use Canada Post street types and
  directions; variants over 40 characters are dropped when a shorter one exists. Spoken prompts
  and the phone step list continue to use the provider sentence.
- The card uses ink `#0E1516` on the light map and `#1E2B2C` on dark, with
  `tripEstimateStyle = .dark`.
- `upcomingManeuvers` holds the next maneuver. It also holds the one after it ("then") when the
  second follows within 250 m.
- `maneuverState` is speed-aware: execute within max(60 m, 6 s of travel), prepare within
  max(400 m, 25 s), and continue beyond 2 km.
- `currentRoadNameVariants` is the road being driven, taken from the step in progress. It used to be
  the upcoming road.
- `CPLaneGuidance` is set as `currentLaneGuidance` only during prepare and execute, and only when
  the route supplies lanes.
- Per-maneuver estimates count down to the next maneuver. Each maneuver's `initialTravelEstimates`
  is its full leg, and trip estimates use the remaining distance and time.
- In Ask first rerouting mode, the core's proposal appears as a persistent alert stating the real
  time and distance change, with **Use new route** (`acceptRerouteProposal(id:)`) and **Keep
  mine** (`declineRerouteProposal(id:)`). A proposal the core withdraws is dismissed. Accepting
  does not also show "New route".
- The core's native safety-camera alert appears once per alert as a six-second banner with the
  distance and location, and a camera marker at the camera's position while it is ahead.
- Settings adds Rerouting (Automatic, Ask first, Keep my route) and Speeding warning (tolerance
  and spoken reminder). Both are written to the core's `NavOSSNavigationPreferencesStore`, shared
  with the phone.
- Arrival pauses the trip with the destination name and a persistent "You've arrived" alert with
  Done (ends the trip) or Keep map. A new route for the same destination while guiding is announced
  with a short "New route" alert. Only one navigation alert shows at a time; a newer message
  replaces the older one instead of being dropped.
- Coordinate spoken guidance with the vehicle audio session without taking over overall volume.

Not yet used: `CPRouteSegment` and `resumeTrip(updatedRouteSegments:currentSegment:rerouteReason:)`
(iOS 26.4) for reroutes. A reroute currently adds the new route's maneuvers to the running session.

An active native trip always exposes an explicit End action. During guidance the three map buttons
are Sound, Report, and Overview/Follow. Idle map buttons are Search, Recenter, and Settings. All use
20 pt semibold filled SF Symbols. Any touch reveals the leading **Trip** and trailing **End**
navigation-bar buttons. Trip opens the Current trip list: Add stop, Stops, Change destination,
View routes, Report, and End navigation. When a route has a traffic credit, a **Traffic** bar button
after End opens the full credit in a navigation alert; route preview shows the full credit. **Stops**
lists the remaining stops in order. Choosing one offers Remove stop or Move earlier, then shows
recalculated alternatives; the current trip keeps guiding until the driver chooses a route. If a
trip starts from the phone while CarPlay search is open, CarPlay returns to the root map. These
controls and Apple's built-in cancel callback share one idempotent teardown path. It cancels route
and search work, clears previews, maneuvers, map overlays, and native navigation state, stops
background guidance, and notifies the phone.

### Resume, reconnect, and stale templates

- Returning to NavOSS from another CarPlay app or a call keeps the template stack and an open route
  preview with its choices. Earlier builds popped to the root map on every activation and discarded
  the preview. A preview is dropped only when a trip started on the phone while NavOSS was away, or
  when the trip it was replacing ended. The preview's location lease is released while away and
  taken again on return.
- Searches and route requests started before switching away keep running, and their results are
  waiting on return.
- The Current trip list refreshes on return and on every trip change, so it never offers actions
  for a trip that ended elsewhere.
- Reconnecting rebuilds the map, the navigation session, and every maneuver from the shared trip
  store, then drains pending Dashboard and Siri requests.

### Share ETA and Contacts decision

The phone experience uses the operating system share sheet for a static ETA message containing only the destination name, estimated arrival, remaining time, and remaining distance. It does not read Contacts, request Contacts permission, expose current coordinates or route geometry, create a tracking link, or maintain a recipient list. Apple's share sheet may suggest recent recipients without making those contacts available to NavOSS.

Do not add a custom recent-contacts browser to the CarPlay navigation app. Contacts access would require a purpose string and explicit limited or full authorization, and arbitrary contact browsing is not an approved `CPMapTemplate` navigation surface. The current CarPlay scene can search, preview, and start its own route, or continue a route started on the phone. Share ETA remains omitted from the vehicle display to keep the first tester slice focused and low-distraction.

A CarPlay Share ETA control remains gated until the native route/background lifecycle is complete and Apple documentation or review confirms a template-compliant, low-distraction interaction. It must not direct a moving driver to complete the action on the phone. Prefer a system-owned communication flow that does not reveal contacts to NavOSS; otherwise omit the control from CarPlay and keep system sharing on the phone.

## Map Rendering

MapLibre React Native 11.3.6 already links MapLibre Native 6.26.0 into the iOS application target using Swift Package Manager. The CarPlay scene can therefore import MapLibre and instantiate a native map view without adding a second map SDK.

Each display owns its own map view and camera, but all displays consume the same native navigation snapshot. Styles must support:

- Light and dark CarPlay appearances.
- Standard, portrait, minimum-size, and ultrawide displays.
- High contrast in direct sunlight and at night.
- Stable route casing, congestion patterns when real traffic exists, and a clearly visible matched-location puck.

After every style load, including hosted Liberty/Dark, offline, offline fallback, and appearance
changes, recognized basemap layers are restyled. Light / dark colours are: land `#E6EAE4` /
`#10181A`; water `#B4CADB` / `#0B161E`; parks `#D5E2CF` / `#13201C`; minor roads `#FFFFFF`
with `#C4CACC` casing / `#2F3B3F` with `#182023` casing; motorways `#F3E0B4` with `#C4B087`
casing / `#5C5446` with `#2A2620` casing; road labels `#4A5357` / `#C3CBCE`. Land-use fills,
footpaths, one-way arrows, 3D buildings, and transit-stop POIs are hidden. During guidance,
recognized road fills and casings widen 2.2× for minor/secondary roads and 1.6× for major/
motorways, then restore afterward. Unknown layers are left alone. The offline styles (bundle
`2026-11-11-v1-798f5c442644`) have the hosted styles' layers verbatim minus the Natural Earth
hillshade raster, so every layer gets the same role (`CarPlayBasemapStyleTests` checks the shipped
offline layer lists). On 2026-11-17 the harness's `--offline` captures of the installed Calgary
region, preview and guidance in light and dark, matched their hosted twins: blue route above muted
roads, legible labels, visible puck, `© OpenMapTiles` attribution. A failed restyle cannot blank
the map: it only sets colours, widths, spacing, visibility of land-use/extrusion/path layers and a
POI filter, and leaves layers it does not recognise as the style drew them.

Overview and preview use `navOSSCarPlayFitCamera`, a flat Web Mercator fit accounting for heading,
padding, and safe area. MapLibre's `setVisibleCoordinates` over-zoomed a 1 km route to about
zoom 17.5 with the guidance card's side padding, leaving the route off screen. The map attributes
`© OpenStreetMap` at the visible map's bottom-left in 9 pt haloed text; offline adds
`© OpenMapTiles`.

The checked-in Expo plugin packages the same `vehicle-arrow.png` used by the phone into the native app target. An ad hoc-signed simulator build with `NAVOSS_CARPLAY_ENTITLEMENT_ENABLED=1` retains `com.apple.developer.carplay-maps` in `__TEXT,__entitlements` on this Mac. Xcode 27's Device Hub has no CarPlay external-display menu; Apple's CarPlay processes crash on missing selectors in the iOS 26.5 runtime and no frames reach the simulated car display. The automated harness therefore mounts the production `NavOSSCarPlayMapViewController` in a simulator-only phone window. OCR, pixel metrics, hashes, and perceptual comparisons reject blank, duplicated, stale, or permission-obscured frames. The visual entrypoint is compiler-gated to Simulator and absent from device binaries.

This renderer simulation complements rather than replaces CarPlay framework testing. Native tests validate shared trip state, route trimming, controls, and lifecycle; a signed TestFlight build and a real wired or wireless CarPlay system remain required to validate `CPMapTemplate` chrome, vehicle input, connection/reconnection, and head-unit-specific behavior.

The `hud-wide-chrome` renderer scenario exercises the production anchoring option with real UIKit
layout at 1024- and 1280-point widths, including inset reveal/hide, and is part of the maintained
visual scenario list. `guidance-maneuver` and `guidance-night` render an 800 × 480 CarPlay frame
with a guidance-card inset while approaching a turn: the maneuver arrow, the asserted current-road
pill, and the compact speed unit. The night run uses the dark style and is over the limit.
`guidance-annotations` feeds harness-only fixture congestion and camera/report markers through the
optional inputs in overview. `community-reports` publishes fixture reports through the community
service's production cache and map-alert path and asserts that all four markers render.
`maneuver-symbols` lays out every turn-card symbol for review.
`guidance-far-stopped` and `guidance-far-moving` exercise a distant maneuver; `guidance-narrow`
asserts the full road name fits below the vehicle without intersecting attribution. Guidance captures
assert the vehicle lies inside the visible map and follow mode has a pitched camera; marker
scenarios assert a marker is on screen. `frame-pacing` measures a 60-second simulated drive at about
60 km/h with 1 Hz fixes: render-frame work p95 fell from 1.0 to 0.4 ms, per-fix work p95 from 2.6
to about 1.2 ms, and frames over 20 ms from two to zero or one. These are simulator measurements,
not phone or head-unit performance.
The `free-drive-*` scenarios feed synthetic fixes and a compass heading through the map's
free-drive entry points (open, straight, turn, stopped, panned, recenter, north-up, no fix, Go,
End, Dashboard) and assert the heading source, follow state, the marker low in the map and no
MapLibre dot.
Per-fix overlay caches re-upload only changed data and reset when the style loads.

Simulators cannot host CarPlay templates on Xcode 27.2: Device Hub disables its CarPlay Simulator
without a cabled physical iPhone. The `flow-*` scenarios therefore cover the whole journey on the
production map: search hub, results, preview with alternatives, guidance with lanes and "then", a
roundabout at night, an ask-first reroute proposal, arrival, end, and Dashboard. Each lays a mock
of CarPlay's own template over the map, with a yellow "HARNESS MOCK" badge. The mock's content
comes from production code: guidance presentation, maneuver symbols, lane specs, result ordering
and distance labels, and reroute proposal text. Its appearance only approximates CarPlay. Places,
lanes, and proposals in these scenarios are harness fixtures. The opt-in `audio-release` scenario exercises the real navigation service,
speech rendering and the player: a prompt cut off by a recording lease, lease release, a prompt
that plays to its end, and a batch of two. It requires working simulator speech output, records no
microphone input, and is selected with `SIMCTL_CHILD_NAVOSS_CARPLAY_VISUAL_SCENARIO=audio-release`
when launching the simulator app; `SIMCTL_CHILD_NAVOSS_GUIDANCE_SPEECH_DIRECT=1` runs it through
the direct-speech fallback. `audio-background` starts a real trip on the fixture route and reports
the app state, for a run that drives it with `simctl location start` and opens another app in
front. Unit tests cover the release order on every path, repeated release
failures and lost callbacks; neither those tests nor the simulator scenario verify ducking,
vehicle-microphone capture or music mixing on a physical head unit.

## Expo Integration

The implementation is split between a local Expo module and app-target source templates:

```text
apps/mobile/modules/navoss-navigation/
  expo-module.config.json
  index.ts
  ios/
    NavOSSNavigationModule.swift
    Core/CarPlayTrip.swift
    Core/CarPlayGuidancePresentation.swift

apps/mobile/carplay/ios/
    NavOSSCarPlayMapViewController.swift
    NavOSSCarPlayManeuverSymbols.swift
    NavOSSCarPlaySceneDelegate.swift
    NavOSSCarPlayDashboardSceneDelegate.swift
    NavOSSCarPlayInstrumentClusterSceneDelegate.swift
    NavOSSCarPlayVoiceSearchCoordinator.swift
    NavOSSCarPlayVisualHarnessViewController.swift
    NavOSSNavigationIntents.swift
    NavOSSPhoneSceneDelegate.swift

apps/mobile/plugins/with-navoss-carplay.cjs
```

The config plugin configures the native API URL and `location` background mode for every iOS navigation build. Builds without CarPlay adopt Expo's supported SDK 57 UIKit scene lifecycle (`EXExpoAppSceneDelegate` via `expo-build-properties` `ios.enableSceneSupport` on `expo` ≥ 57.0.23): UIKit stops an app linked against the iOS 27 SDK at launch (`_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`, `SIGTRAP`) unless it adopts the scene life cycle, and Expo's delegate starts React Native in the connecting scene's window with cold-launch URL and browsing-web user-activity options rebuilt for `Linking.getInitialURL()`. CarPlay builds declare `NavOSSPhoneSceneDelegate` alongside the CarPlay scenes and keep (or restore across `expo prebuild --no-clean`) the template `AppDelegate` React Native start, moving the started root view into a window created for the scene (and supporting the simulator visual harness). CI's CarPlay generated sources job and both TestFlight workflows fail a CarPlay project whose `AppDelegate.swift` does not start React Native in `didFinishLaunching`. When `NAVOSS_CARPLAY_ENABLED=1`, the plugin also:

- Adds the main CarPlay, Dashboard, and instrument-cluster scenes to the same manifest, with
  `CPSupportsDashboardNavigationScene`, `CPSupportsInstrumentClusterNavigationScene` and
  `UIApplicationSupportsMultipleScenes`.
- Adds every Swift file in `apps/mobile/carplay/ios` (the plugin's `sourceFiles`) to the
  application target. A unit test fails when that list and the directory disagree. CI's CarPlay
  generated sources job regenerates the project and fails when any copy differs from its source.
- Adds the navigation entitlement only when `NAVOSS_CARPLAY_ENTITLEMENT_ENABLED=1`.

When CarPlay is disabled, the plugin clears any prior CarPlay/NavOSS scene manifest and entitlement, and gives an `AppDelegate.swift` from before Expo scene support (its React Native start deferred behind the NavOSS marker) the template start back, before Expo's `ios.enableSceneSupport` checks either file (its mods are registered first, so they run last). Expo then owns the phone scene manifest and `AppDelegate` cleanly, even across `expo prebuild --no-clean` flavour switches and over an `ios/` project generated before it. Background location is not a CarPlay entitlement: it supports an active trip on the phone and stops on End or confirmed arrival.

In CarPlay builds, `NavOSSPhoneSceneDelegate` forwards cold-launch URL contexts, universal-link user activities, and quick actions to `AppDelegate`, which populates `ExpoLinkingRegistry.shared.initialURL` for `expo-router` (`ExpoLinking.getLinkingURL()`). Only React Native's legacy `RCTLinkingManager.getInitialURL()` (which reads `launchOptions` captured at `didFinishLaunching` and is unused by `expo-router` on iOS or by NavOSS JS code) would still see empty `launchOptions` in CarPlay builds; moving CarPlay builds themselves onto `EXExpoAppSceneDelegate` (or SDK 58's template scene delegate) waits until Expo resolves scene-reconnect duplicate-root handling (`expo/expo#55145`) and provides a clean hook for CarPlay's window/harness setup.

The ignored generated `ios/` directory remains disposable. All native behavior and configuration must regenerate from the module and plugin.

## Implementation Order

1. Complete: Apple approved the CarPlay Navigation App capability for `org.navoss.mobile` on 2026-07-21.
2. Complete for tester flow: native matched location, background progress, rerouting, speech, transient recovery, and deterministic replay.
3. Complete: the phone consumes native snapshots and no longer owns a second active location/reroute loop.
4. Complete: add a gated native CarPlay scene, shared trip bridge, MapLibre route rendering, maneuvers, estimates, reconnect state, and a minimal phone companion for routes started on the phone.
5. Enable the approved capability and regenerate provisioning only in a dedicated CarPlay build configuration after route loading and background continuity are complete.
6. Complete for main display: native search, route preview, `CPNavigationSession`, maneuvers, estimates, cancellation, and disconnect/reconnect behavior.
7. Add Dashboard rendering and guarded cluster/HUD metadata.
8. Validate in Simulator, a physical iPhone while locked, and at least one wired and one wireless real CarPlay system.

## Validation Matrix

Apple recommends testing at least these simulator configurations:

| Configuration   | Resolution | Scale |
| --------------- | ---------: | ----: |
| Minimum         |  748 x 456 |   @2x |
| Portrait        | 768 x 1024 |   @2x |
| Standard        |  800 x 480 |   @2x |
| High resolution | 1920 x 720 |   @3x |

Additional required checks:

- Phone locked before and during navigation.
- CarPlay connected before app launch and connected mid-route.
- Main display and Dashboard connecting and disconnecting in either order.
- Route started on phone, started in CarPlay, rerouted, canceled, and resumed.
- No network, stale route/search provider, poor GPS, and skipped location updates.
- Voice prompt mixing with radio, calls, Siri, and other audio apps.
- Light, dark, portrait, ultrawide, touch, rotary, and touchpad interaction.
- Real vehicle or aftermarket-system testing; Simulator is not sufficient for lock, Siri, or audio behavior.

## Approval-Ready Evidence

The capability request and eventual App Review submission should be backed by:

- A working account-free navigation flow on iPhone.
- A privacy policy and accurate location/background-use disclosure.
- Screens or a short capture showing search, route preview, and active guidance.
- Reliable rerouting, voice, arrival, and network-loss behavior.
- Clear source attribution and no claim of live traffic while unavailable.
- A driver-distraction review showing that all vehicle interactions use approved templates.

## Apple References

- [Requesting CarPlay Entitlements](https://developer.apple.com/documentation/carplay/requesting-carplay-entitlements)
- [Request access to managed capabilities](https://developer.apple.com/help/account/capabilities/capability-requests/)
- [Displaying Content in CarPlay](https://developer.apple.com/documentation/carplay/displaying-content-in-carplay)
- [Integrating CarPlay with Your Navigation App](https://developer.apple.com/documentation/carplay/integrating-carplay-with-your-navigation-app)
- [CPMapTemplate](https://developer.apple.com/documentation/carplay/cpmaptemplate)
- [CPNavigationSession](https://developer.apple.com/documentation/carplay/cpnavigationsession)
- [Using the CarPlay Simulator](https://developer.apple.com/documentation/carplay/using-the-carplay-simulator)
- [CarPlay Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/carplay)
- [Turbocharge your app for CarPlay](https://developer.apple.com/videos/play/wwdc2025/216/)
- [Rev up your CarPlay app](https://developer.apple.com/videos/play/wwdc2026/212/)
