# North America rollout

How to take NavOSS from Canada to Canada, the United States and Mexico without importing or building
anything large on the production VM. The design and its limits are in
[`docs/architecture/north-america.md`](../architecture/north-america.md#north-america-coverage-implementation).

**Status (2026-12-26): nothing here has been run against production.** The code, scripts and tests
exist; production still declares `canada`. No continental graph or search index has been built, and
the container steps below have been tested with stand-in tools only. Sizes marked _estimate_ are not
measurements: record the real ones here when a step first runs.

Every step can be done alone and undone alone. Four things change separately:

| Change        | Where                        | What drivers get                              | Undo                                 |
| ------------- | ---------------------------- | --------------------------------------------- | ------------------------------------ |
| Routing graph | VM, `VALHALLA_DATA_DIR`      | Nothing new: the API still declares `canada`  | `graph-release.sh rollback`          |
| Search index  | Search host, `NOMINATIM_URL` | Nothing new while the declaration is `canada` | Restore `.env`; the local index runs |
| Declaration   | VM, `NAVOSS_SERVICE_AREAS`   | Search and routes in the newly declared areas | Restore `.env`                       |
| Offline packs | R2, WAF rules, manifest      | New regions in Offline maps                   | Reinstall the previous manifest      |

Declare an area only when both the graph and the index hold it. `/ready` fails otherwise, and the API
publishes only the areas whose probes answered.

## 0. Before starting

- **Owner:** decide the first scope. The continent is the target; a smaller first step uses the same
  commands, for example `canada washington oregon` for the graph, the index and the declaration. All
  parts of a merge must have the same OSM timestamp; the script refuses a mix.
- **Staging machine** (a workstation or a rented host, never the production VM): Docker, `osmium-tool`,
  `jq`, `curl`, and the disk each step asks for. The scripts require 60 GB free for the inputs,
  150 GB for the graph and 600 GB for the search index of an area outside Canada, and refuse below
  that (`STAGE_MIN_FREE_GB` overrides it, for a small sample only).
- **Search host:** 64-128 GB of memory and 1-2 TB of NVMe for a continental Nominatim. This is the
  planning envelope in the architecture document, not a measurement. The production VM cannot do it.
- Open a session that survives a disconnect (`tmux`). The import takes days.

Geofabrik keeps dated files for a limited time. Pick one version and use it for every step:

```sh
export GEOFABRIK_VERSION=261225
export NAVOSS_ARTIFACT_ROOT=/path/with/space/navoss-artifacts
export NAVOSS_STAGE_HOST=workstation    # refused beside a deployed .env
```

`north-america-latest` is served from an undated mirror, so `north-america` always needs an explicit
version. A single extract can lag: on 2026-12-26 Yukon's newest was 261201 while every other area had 261225. Use `canada` instead of a list that contains `yukon`.

Measured downloads for 261225: North America 19,611,634,287 bytes; United States 12,352,411,234;
Canada 6,470,390,582; Mexico 651,965,730.

## 1. Build the routing graph on the staging machine

```sh
cd infra/compose
./stage-coverage.sh inputs   north-america   # download, MD5, seasonal and ice roads removed
./stage-coverage.sh valhalla north-america   # two passes with the admin repair between them
./graph-release.sh pack      north-america
./graph-release.sh check "$NAVOSS_ARTIFACT_ROOT/graph-releases/valhalla-north-america-$GEOFABRIK_VERSION"
```

`VALHALLA_BUILD_CPUS`, `VALHALLA_BUILD_CPUSET` and `VALHALLA_BUILD_MEMORY` default to values chosen
for the production VM (4 cores, 8 GB); raise them on a workstation. For scale, Canada (6.5 GB of OSM
data) took 35 minutes on 4 cores and left a 3.9 GB directory; the continent is three times the input,
so expect roughly 12 GB and several hours (_estimate_).

One part has been run on the real continent (2026-12-26, Valhalla 3.8.2, the 261225 extract before road
filtering, no container): `valhalla_build_admins` took 24 minutes and 752 MB of memory. It produced all
96 provinces and states but no country record for the United States. The admin repair added that record
and linked every state in 8 seconds, using at most 292 MB of the 1 GB it is allowed.

`check` starts Valhalla as production does, without capabilities and within `GRAPH_CHECK_MEMORY`
(8 GB), and routes every matrix corridor inside the graph. It prints the memory in use afterwards.
Use that figure for `GRAPH_MEM_LIMIT` below, with room for load, and record it here. The VM has 24 GB
for everything.

## 2. Install the graph and switch to it (VM, owner)

Copy the release directory with any tool that keeps the files intact; `install` verifies every
SHA-256. Then, on the VM:

```sh
rsync -a --partial "$RELEASE/" <production-vm>:/srv/navoss/artifacts/incoming/valhalla-north-america-261225/
```

```sh
cd <deployed infra/compose>
v() { sed -n "s/^$1=//p" .env; }
sudo -n ./graph-release.sh install /srv/navoss/artifacts/incoming/valhalla-north-america-261225
sudo -n env COMMUNITY_TRAFFIC_MODE="$(v COMMUNITY_TRAFFIC_MODE)" \
  NAVOSS_OFFLINE_MANIFEST_DIR="$(v NAVOSS_OFFLINE_MANIFEST_DIR)" GRAPH_MEM_LIMIT=<from step 1> \
  ./graph-release.sh activate /srv/navoss/artifacts/valhalla-north-america-261225
```

`install` never changes an existing directory. `activate` runs `check-stack.sh` before changing
anything, backs up `.env`, points it at the new graph, restarts `valhalla` and `api`, and runs the
checks again. If they fail it restores the previous graph by itself. The API is unavailable while
Valhalla loads.

The declaration is still `canada`, so this step can stay in place as long as needed. Run the Canada
matrix against production now, because the graph under it changed:

```sh
NAVOSS_API_URL=https://navoss-api.yassin.app pnpm --filter @navoss/api test:routes:canada
```

Roll back with the command `activate` printed: `./graph-release.sh rollback .env.pre-graph-<timestamp>`.
Delete `incoming/` after activation; keep the previous graph until the new one has served for a week.

A stack that serves the verified community-traffic graph (`COMMUNITY_TRAFFIC_MODE=live`) is refused:
its graph carries its own traffic archive and mask.

## 3. Build the search index on the search host

```sh
curl -fLO https://nominatim.org/data/us_postcodes.csv.gz
curl -fLO https://nominatim.org/data/tiger-nominatim-preprocessed-latest.csv.tar.gz
export NOMINATIM_US_POSTCODES="$PWD/us_postcodes.csv.gz"
export NOMINATIM_TIGER_ADDRESSES="$PWD/tiger-nominatim-preprocessed-latest.csv.tar.gz"
./stage-coverage.sh nominatim north-america
```

- The postcode file (402,308 bytes) adds ZIP codes OpenStreetMap has no object for. The TIGER file
  (1,896,468,161 bytes) adds interpolated US house numbers. Both are optional and neither import has
  been exercised by this repository.
- `NOMINATIM_OSM2PGSQL_CACHE`, `NOMINATIM_IMPORT_*` and `NOMINATIM_SERVE_MEMORY` default to values for
  Canada on the production VM. Raise them for a continental import.
- Record the time, the peak disk and the database size here. Nothing about a continental index is
  measured yet; Canada took 147 minutes and 18 GB.

Copy the graph release to this machine as well, or build it here: the next step needs both.

## 4. Check the staged pair

```sh
./stage-coverage.sh serve  north-america     # staged API on 127.0.0.1:18300, declares every area
./stage-coverage.sh verify north-america     # /v2/config, /ready and one route per area
NAVOSS_API_URL=http://127.0.0.1:18300 pnpm --filter @navoss/api test:routes:north-america
NAVOSS_API_URL=http://127.0.0.1:18300 pnpm --filter @navoss/api test:routes:canada
./stage-coverage.sh stop   north-america
```

Search needs a person as well as a script. Try at least these against the staged `/v1/search`, from an
origin in the same city, and record the first result:

| City        | Queries                                                                   |
| ----------- | ------------------------------------------------------------------------- |
| New York    | `350 5th Ave, New York, NY 10118`, `10001`, `JFK`                         |
| Los Angeles | `Hollywood Bowl`, `90210`                                                 |
| Austin      | `1100 Congress Ave, Austin TX 78701`                                      |
| Miami       | `33139`, `Little Havana`                                                  |
| Montreal    | `Hôtel de ville`, `hotel de ville montreal`, `H2Y 1C6`                    |
| Mexico City | `Ángel de la Independencia`, `Paseo de la Reforma 222, CDMX`, `06600`     |
| Calgary     | `T2P 2M7`, a civic address, a business (nothing may be worse than before) |

A postal code that OpenStreetMap does not hold returns no result. That is correct: NavOSS does not
guess a position.

## 5. Declare the new coverage (VM, owner)

The search host must be reachable from the VM over a private network only; Nominatim has no
authentication. Run it there with the settings the `nominatim` service has in `compose.yaml`.

```sh
cp -p .env ".env.pre-north-america-$(date -u +%Y%m%dT%H%M%SZ)"
```

Edit three values:

```dotenv
NOMINATIM_URL=http://<search-host>:8080/
NOMINATIM_DATASET_VERSION=north-america-geofabrik-2026-12-25
NAVOSS_SERVICE_AREAS=north-america
```

```sh
docker compose config --quiet
docker compose up -d --no-build --wait --wait-timeout 600 api
COMMUNITY_TRAFFIC_MODE="$(v COMMUNITY_TRAFFIC_MODE)" \
  NAVOSS_OFFLINE_MANIFEST_DIR="$(v NAVOSS_OFFLINE_MANIFEST_DIR)" ./check-stack.sh
NAVOSS_API_URL=https://navoss-api.yassin.app pnpm --filter @navoss/api test:routes:north-america
```

The API refuses to start when `NOMINATIM_DATASET_VERSION` does not name every declared area. The local
`nominatim` service keeps running with the Canada index: it is the rollback. To roll back, restore the
`.env` backup, run the same `up` and check again. Restore the declaration before a graph rollback;
`graph-release.sh rollback` insists on it.

What does not change: `/v1/config` stays the Calgary answer for old clients. Builds from 75 on read the
coverage from `/v2/config`, so they offer the new areas without an update; that follows from their code
and has not been seen on a device. `/v2/config` grows to about 875 KB (277 KB compressed).

## 6. Publish offline packs

Independent of steps 1-5: packs are built from their own dated extracts with the offline engine.

```sh
./infra/offline/build.sh --list-regions
./infra/offline/build.sh --estimate --regions calgary,alberta,seattle-tacoma,portland
```

**Storage budget.** R2's free tier is 10 GB. The [automatic stop](../../infra/offline/README.md#automatic-stop)
turns downloads off above 5 GB, and a replacement keeps two releases for seven days, so one release
should stay under 2.5 GB. The current one is 1.45 GB. That leaves room for roughly a gigabyte: a few
city packs, not a state the size of California. The whole catalogue is far above the free tier.

| Phase | Contents                                                 | Needs                                                                                    |
| ----- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A     | Today's two regions plus two to four city packs          | Nothing: stay under 2.5 GB per release                                                   |
| B     | All Canadian and US city packs, about 17 GB with phase A | Owner: paid R2 storage, new guard and usage-check limits                                 |
| C     | Provinces, states and regions, about 66 GB with A and B  | As B; most maps files exceed the 512 MiB cache limit, so every download is a billed read |

Raising a limit is an owner decision with a cost: change `--stop-bytes` for the guard, the limits in
`r2-usage.mts` and the cost model in [`offline.md`](../architecture/offline.md#cost-model) together.

One release holds **every** published region, because the manifest names one graph and one data date.
To add packs, build a release with the old and new regions together. Then follow
[Publish a release](../../infra/offline/README.md#publish-a-release) and
[Replace a release](../../infra/offline/README.md#replace-a-release): upload, cache check, WAF rules,
`verify-hosting`, install the manifest. Undo by reinstalling the previous manifest inside the grace
period.

## 7. After the rollout

- Update `docs/architecture/north-america.md`, `docs/data-sources.md`, `README.md` and the website from
  "in development" to what production serves. Do this after step 5 passes, not before.
- Say "Canada, the United States and Mexico" for search and routing only. Cameras stay Calgary and
  Toronto; official road events stay Alberta, British Columbia (with Kelowna) and Ontario. There is no
  live traffic.
- The [activation gates](../architecture/north-america.md#activation-gates) still apply before any
  public claim, including drives on a real phone in more than one region.

## Clean up

Delete on the staging machine when both releases are live: `imports/`, the staged graph and index
directories, `graph-releases/`. On the VM: `incoming/` at once, the previous graph after a week.
