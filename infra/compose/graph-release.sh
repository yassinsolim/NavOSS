#!/bin/sh
# Moves a Valhalla graph built on another machine to the server and switches to it, without
# importing or building anything there (docs/operations/north-america-rollout.md):
#
#   on the staging machine, after `stage-coverage.sh valhalla` for the same areas:
#     GEOFABRIK_VERSION=261225 ./graph-release.sh pack north-america
#     ./graph-release.sh check <artifact root>/graph-releases/valhalla-north-america-261225
#   on the server, after copying that directory to it:
#     sudo -n ./graph-release.sh install  /path/to/valhalla-north-america-261225
#     sudo -n ./graph-release.sh activate <artifact root>/valhalla-north-america-261225
#     sudo -n ./graph-release.sh rollback .env.pre-graph-<timestamp>
#
# A release directory is never changed: `install` refuses an existing target, `activate` only
# points .env at it, and the previous graph stays where it was. The API keeps declaring the areas it
# declared before; changing NAVOSS_SERVICE_AREAS is a separate, later step.
set -eu
umask 022

script_dir=$(cd "$(dirname "$0")" && pwd)
. "${script_dir}/coverage-areas.sh"
root=${NAVOSS_ARTIFACT_ROOT:-/srv/navoss/artifacts}
valhalla_image=ghcr.io/valhalla/valhalla-scripted:3.8.2
speeds_url=https://raw.githubusercontent.com/OpenStreetMapSpeeds/schema/c9c6872d5ec656f5d290944b44eb1a103ed539fa/default_speeds.json
env_file=${script_dir}/.env
matrices=${NAVOSS_ROUTE_MATRICES:-${script_dir}/../../apps/api/scripts}
# What Valhalla serves from. The last two are rewritten by the image when it starts.
graph_files='valhalla_tiles.tar admins.sqlite default_speeds.json timezones.sqlite'
image_files='valhalla.json file_hashes.txt'

fail() {
  echo "graph-release: $*" >&2
  exit 1
}

if [ "$#" -lt 2 ]; then
  sed -n '2,17p' "$0" >&2
  exit 64
fi
step=$1
shift

env_value() {
  # env_value KEY [FILE]: the last value of KEY, as Compose reads it.
  sed -n "s/^$1=//p" "${2:-${env_file}}" | tail -n 1
}

set_env() {
  # set_env KEY VALUE FILE: replaces KEY's line, or appends it.
  awk -v key="$1" -v value="$2" '
    index($0, key "=") == 1 { if (!done) print key "=" value; done = 1; next }
    { print }
    END { if (!done) print key "=" value }
  ' "$3" >"$3.edit"
  # Written through the existing file, which keeps its owner and mode.
  cat "$3.edit" >"$3"
  rm -f "$3.edit"
}

verify_release() {
  # verify_release DIR: every file is present, listed and unchanged.
  [ -f "$1/release.json" ] && [ -f "$1/SHA256SUMS" ] || fail "$1 is not a graph release."
  jq -e '.schemaVersion == 1 and .kind == "valhalla-graph" and (.areas | length) > 0' "$1/release.json" >/dev/null ||
    fail "$1/release.json is not a graph release description."
  [ "$(jq -r .valhallaImage "$1/release.json")" = "${valhalla_image}" ] ||
    fail "$1 was built with $(jq -r .valhallaImage "$1/release.json"), not ${valhalla_image}."
  for file in ${graph_files} release.json; do
    grep -q "  ${file}\$" "$1/SHA256SUMS" || fail "$1/SHA256SUMS does not list ${file}."
  done
  (cd "$1" && sha256sum --check --strict --quiet SHA256SUMS >&2) || fail "$1 does not match its SHA256SUMS."
}

require_server() {
  [ -r "${env_file}" ] || fail "${env_file} is missing: run this on the server, from its infra/compose."
  live=$(env_value VALHALLA_DATA_DIR)
  case "${live}" in
    '') fail "${env_file} sets no VALHALLA_DATA_DIR." ;;
    /*) ;;
    *) live=${script_dir}/${live} ;;
  esac
  [ -d "${live}" ] || fail "The live graph ${live} does not exist."
}

refuse_traffic_graph() {
  # The verified traffic overlay serves its own archive with its own graph id.
  if [ "$(env_value COMMUNITY_TRAFFIC_MODE)" = live ] || [ -n "$(env_value COMMUNITY_TRAFFIC_GRAPH_ID)" ]; then
    fail 'this stack uses the verified traffic graph (README.md, "Verified serving graph and dead-end mask"); it cannot take a base graph.'
  fi
}

restart_graph() {
  # The API restarts with the graph: its published traffic releases do not outlive one.
  docker compose --project-directory "${script_dir}" config --quiet &&
    docker compose --project-directory "${script_dir}" up -d --no-build --wait --wait-timeout "${GRAPH_WAIT_SECONDS:-900}" valhalla api &&
    "${script_dir}/check-stack.sh"
}

case "${step}" in
  pack)
    label=$(printf '%s' "$*" | tr ' ' '-')
    case "${GEOFABRIK_VERSION:-}" in
      [0-9][0-9][0-9][0-9][0-9][0-9]) ;;
      *) fail 'set GEOFABRIK_VERSION (YYMMDD) to the staged extract.' ;;
    esac
    name=valhalla-${label}-${GEOFABRIK_VERSION}
    stage=${root}/${name}
    release=${root}/graph-releases/${name}
    areas=$(coverage_areas "$@")
    [ -f "${stage}/.navoss-stage-complete" ] || fail "${stage} is not complete; finish 'stage-coverage.sh valhalla' first."
    [ ! -e "${release}" ] || fail "${release} already exists; releases are never changed."
    (cd "${stage}" && sha256sum --check --strict --quiet .navoss-stage-complete >&2) ||
      fail "${stage} changed after it was completed."
    install -d -m 0755 "${root}/graph-releases"
    next=${release}.next
    rm -rf "${next}"
    install -d -m 0755 "${next}"
    for file in ${graph_files} ${image_files} default_speeds.provenance; do
      [ -f "${stage}/${file}" ] || case " ${graph_files} " in *" ${file} "*) fail "${stage}/${file} is missing." ;; *) continue ;; esac
      case " ${graph_files} " in
        # Hard links: a North America archive is too large to keep twice, and nothing rewrites it.
        *" ${file} "*) ln "${stage}/${file}" "${next}/${file}" 2>/dev/null || cp "${stage}/${file}" "${next}/${file}" ;;
        *) cp "${stage}/${file}" "${next}/${file}" ;;
      esac
    done
    printf '%s\n' "${areas}" | jq -R . | jq -s --arg name "${name}" --arg version "${GEOFABRIK_VERSION}" --arg image "${valhalla_image}" \
      --argjson bytes "$(stat -c %s "${next}/valhalla_tiles.tar")" \
      '{schemaVersion: 1, kind: "valhalla-graph", name: $name, geofabrikVersion: $version, valhallaImage: $image, archiveBytes: $bytes, areas: .}' \
      >"${next}/release.json"
    (cd "${next}" && find . -type f ! -name SHA256SUMS | sed 's|^\./||' | LC_ALL=C sort | xargs sha256sum >SHA256SUMS)
    mv -T "${next}" "${release}"
    echo "Packed ${release} ($(du -sh "${release}" | cut -f 1)). Check it, then copy the directory to the server."
    ;;

  check)
    release=$(cd "$1" && pwd)
    verify_release "${release}"
    # The image writes valhalla.json and file_hashes.txt where it serves from, so it gets a copy.
    scratch=$(mktemp -d "$(dirname "${release}")/.graph-check.XXXXXX")
    cleanup() {
      docker rm -f navoss-graph-check >/dev/null 2>&1 || true
      rm -rf "${scratch}"
    }
    trap cleanup EXIT
    trap 'exit 1' HUP INT TERM
    for file in ${graph_files} ${image_files}; do
      [ -f "${release}/${file}" ] || continue
      case "${file}" in
        *.tar | *.sqlite) ln "${release}/${file}" "${scratch}/${file}" 2>/dev/null || cp "${release}/${file}" "${scratch}/${file}" ;;
        *) cp "${release}/${file}" "${scratch}/${file}"; chmod a+rw "${scratch}/${file}" ;;
      esac
    done
    chmod a+rwx "${scratch}"
    docker rm -f navoss-graph-check >/dev/null 2>&1 || true
    # As production runs it: no capabilities, a memory limit without swap.
    docker run -d --name navoss-graph-check --cap-drop ALL --security-opt no-new-privileges:true \
      --cpus 2 --memory "${GRAPH_CHECK_MEMORY:-8g}" --memory-swap "${GRAPH_CHECK_MEMORY:-8g}" -p 127.0.0.1:18002:8002 \
      -e build_admins=True -e build_elevation=False -e build_tar=True -e build_time_zones=False \
      -e force_rebuild=False -e server_threads=2 -e tile_urls= -e traffic_name= \
      -e use_default_speeds_config=True -e use_tiles_ignore_pbf=True \
      -e default_speeds_config_url="${speeds_url}" \
      -v "${scratch}:/custom_files" "${valhalla_image}" >/dev/null
    waited=0
    until curl --fail --silent --max-time 5 http://127.0.0.1:18002/status >/dev/null 2>&1; do
      [ "$(docker inspect --format '{{.State.Running}}' navoss-graph-check)" = true ] ||
        fail 'Valhalla stopped; it cannot serve this graph within GRAPH_CHECK_MEMORY.'
      [ "${waited}" -lt "${GRAPH_WAIT_SECONDS:-900}" ] || fail 'Valhalla did not answer /status in time.'
      sleep 5
      waited=$((waited + 5))
    done
    # Every matrix corridor inside the graph's areas, asked of Valhalla itself: no search index or
    # API is needed for a graph.
    cases=$(jq -c --slurpfile release "${release}/release.json" --argjson registered "$(coverage_areas north-america | jq -R . | jq -cs .)" '
      . as $matrix | .corridors[]
      | select(([.tags[] | select(. as $tag | $registered | index($tag))] - $release[0].areas) == [])
      | {id, range: .distanceRangeKm, origin: $matrix.anchors[.originAnchorId].coordinate,
         destination: $matrix.anchors[.destinationAnchorId].coordinate}' \
      "${matrices}/route-quality-canada.json" "${matrices}/route-quality-north-america.json")
    [ -n "${cases}" ] || fail 'no route case lies inside this graph.'
    checked=0
    failed=0
    while IFS= read -r route; do
      checked=$((checked + 1))
      id=$(printf '%s' "${route}" | jq -r .id)
      kilometres=$(printf '%s' "${route}" | jq -c '{costing: "auto", directions_type: "none", units: "kilometers", locations: [
          {lat: .origin.latitude, lon: .origin.longitude}, {lat: .destination.latitude, lon: .destination.longitude}]}' |
        curl --fail --silent --max-time 60 --header 'content-type: application/json' --data-binary @- http://127.0.0.1:18002/route |
        jq -r '.trip.summary.length') || kilometres=
      if printf '%s' "${route}" | jq -e --arg km "${kilometres:-0}" '($km | tonumber) >= .range[0] and ($km | tonumber) <= .range[1]' >/dev/null; then
        printf 'PASS %s %s km\n' "${id}" "${kilometres}"
      else
        failed=$((failed + 1))
        printf 'FAIL %s: %s km, expected %s\n' "${id}" "${kilometres:-no route}" "$(printf '%s' "${route}" | jq -c .range)" >&2
      fi
    done <<EOF
${cases}
EOF
    printf 'Memory in use after the routes: %s\n' "$(docker stats --no-stream --format '{{.MemUsage}}' navoss-graph-check)"
    [ "${failed}" -eq 0 ] || fail "${failed} of ${checked} routes failed."
    echo "Graph check passed: ${checked} routes."
    ;;

  install)
    require_server
    release=$(cd "$1" && pwd)
    target=${root}/$(basename "${release}")
    case "$(basename "${release}")" in valhalla-*) ;; *) fail 'a graph release directory is named valhalla-<areas>-<version>.' ;; esac
    [ ! -e "${target}" ] || fail "${target} already exists; releases are never changed."
    verify_release "${release}"
    needed=$(($(du -sk "${release}" | cut -f 1) / 1048576 + ${GRAPH_MIN_FREE_GB:-20}))
    free=$(($(df -Pk "${root}" | awk 'NR == 2 { print $4 }') / 1048576))
    [ "${free}" -ge "${needed}" ] || fail "${root} has ${free} GB free; installing needs ${needed} GB."
    next=${target}.next
    rm -rf "${next}"
    install -d "${next}"
    (cd "${release}" && cut -c 67- SHA256SUMS) | while IFS= read -r file; do
      cp "${release}/${file}" "${next}/${file}"
    done
    cp "${release}/SHA256SUMS" "${next}/SHA256SUMS"
    verify_release "${next}"
    # The container has no capabilities, so the directory needs the ownership the live one has.
    for file in "${next}"/*; do
      reference=${live}/$(basename "${file}")
      [ -e "${reference}" ] || reference=${live}/valhalla_tiles.tar
      chown --reference="${reference}" "${file}"
      chmod --reference="${reference}" "${file}"
    done
    chown --reference="${live}" "${next}"
    chmod --reference="${live}" "${next}"
    mv -T "${next}" "${target}"
    echo "Installed ${target}. The live graph is still ${live}."
    ;;

  activate)
    require_server
    refuse_traffic_graph
    target=$(cd "$1" && pwd)
    [ "$(dirname "${target}")" = "$(cd "${root}" && pwd)" ] || fail "install the release first: ${target} is not in ${root}."
    [ "${target}" != "$(cd "${live}" && pwd)" ] || fail "${target} is already live."
    # valhalla.json and file_hashes.txt change once a graph has been served, so an earlier release
    # is verified by the files that never do.
    (cd "${target}" && for file in ${graph_files} release.json; do grep "  ${file}\$" SHA256SUMS || exit 1; done |
      sha256sum --check --strict --quiet >&2) || fail "${target} does not match its SHA256SUMS."
    declared=$(env_value NAVOSS_SERVICE_AREAS)
    declared_areas=$(coverage_areas $(printf '%s' "${declared:-alberta,british-columbia}" | tr ',' ' '))
    missing=$(printf '%s\n' "${declared_areas}" | jq -R . | jq -rs --slurpfile release "${target}/release.json" '. - $release[0].areas | join(", ")')
    [ -z "${missing}" ] || fail "the API declares ${missing}, which this graph lacks."
    "${script_dir}/check-stack.sh" || fail 'the stack fails its own checks before any change; nothing was changed.'
    backup=${env_file}.pre-graph-$(date -u +%Y%m%dT%H%M%SZ)
    cp -p "${env_file}" "${backup}"
    set_env VALHALLA_DATA_DIR "${target}" "${env_file}"
    [ -z "${GRAPH_MEM_LIMIT:-}" ] || set_env VALHALLA_MEM_LIMIT "${GRAPH_MEM_LIMIT}" "${env_file}"
    if restart_graph; then
      echo "Serving ${target}. Roll back with: ./graph-release.sh rollback ${backup}"
      exit 0
    fi
    echo 'graph-release: the new graph failed; restoring the previous one.' >&2
    cp -p "${backup}" "${env_file}"
    restart_graph || fail "the previous graph did not pass either; .env is restored from ${backup}."
    fail "the previous graph ${live} is serving again."
    ;;

  rollback)
    require_server
    refuse_traffic_graph
    backup=$1
    [ -r "${backup}" ] || fail "${backup} is missing or unreadable."
    previous=$(env_value VALHALLA_DATA_DIR "${backup}")
    [ -n "${previous}" ] || fail "${backup} sets no VALHALLA_DATA_DIR."
    # Only the graph goes back; an area declared since would have no roads.
    [ "$(env_value NAVOSS_SERVICE_AREAS)" = "$(env_value NAVOSS_SERVICE_AREAS "${backup}")" ] ||
      fail "NAVOSS_SERVICE_AREAS changed after ${backup}; restore that declaration first."
    set_env VALHALLA_DATA_DIR "${previous}" "${env_file}"
    set_env VALHALLA_MEM_LIMIT "$(env_value VALHALLA_MEM_LIMIT "${backup}")" "${env_file}"
    restart_graph || fail 'the previous graph did not pass its checks.'
    echo "Serving ${previous} again."
    ;;

  *)
    echo "Unknown step: ${step}" >&2
    exit 64
    ;;
esac
