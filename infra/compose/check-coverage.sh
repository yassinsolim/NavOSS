#!/bin/sh
# Checks that a NavOSS API serves exactly the provinces and states it is told to declare, from data
# that holds them. Used by check-stack.sh (live) and against a staged API before a cutover:
#
#   NAVOSS_BASE_URL=http://127.0.0.1:18300 NAVOSS_SERVICE_AREAS=alberta,british-columbia,ontario \
#     ./check-coverage.sh
#
# NAVOSS_SERVICE_AREAS takes the same ids and country groups as the API. Every request uses committed
# public anchors (route-quality-canada.json, route-quality-north-america.json), never private trips.
set -eu
script_dir=$(cd "$(dirname "$0")" && pwd)
. "${script_dir}/coverage-areas.sh"

base_url="${NAVOSS_BASE_URL:-http://127.0.0.1:8080}"
env_file="${script_dir}/.env"
if [ -z "${NAVOSS_SERVICE_AREAS:-}" ] && [ -r "${env_file}" ]; then
  NAVOSS_SERVICE_AREAS=$(sed -n 's/^NAVOSS_SERVICE_AREAS=//p' "${env_file}" | tail -n 1)
fi
areas="${NAVOSS_SERVICE_AREAS:-alberta,british-columbia}"
canada_matrix="${ROUTE_QUALITY_CANADA:-${script_dir}/../../apps/api/scripts/route-quality-canada.json}"
north_america_matrix="${ROUTE_QUALITY_NORTH_AMERICA:-${script_dir}/../../apps/api/scripts/route-quality-north-america.json}"

fail() {
  echo "check-coverage: $*" >&2
  exit 1
}

# shellcheck disable=SC2046 # area ids hold no spaces
area_list=$(coverage_areas $(printf '%s' "${areas}" | tr ',' ' '))
expected=$(printf '%s\n' "${area_list}" | jq -R . | jq -cs sort)
registered=$(coverage_areas north-america | jq -R . | jq -cs .)

# Shipped v1 clients keep the strict Calgary configuration whatever is declared.
curl --fail --silent --show-error "${base_url}/v1/config" |
  jq -e '.apiVersion == "v1" and .coverage.id == "calgary-ab" and .coverage.displayName == "Calgary, Alberta" and .endpoints.routes == "/v1/routes" and (.coverage | has("serviceAreas") | not)' >/dev/null ||
  fail '/v1/config is not the strict v1 Calgary configuration'
curl --fail --silent --show-error "${base_url}/v2/config" |
  jq -e --argjson expected "${expected}" '([.coverage.serviceAreas[].id] | sort) == $expected and all(.coverage.serviceAreas[]; .boundary.type == "MultiPolygon") and .endpoints.routes == "/v2/routes"' >/dev/null ||
  fail "/v2/config does not declare exactly ${areas}"
ready=$(curl --silent --show-error "${base_url}/ready")
printf '%s' "${ready}" | jq -e '.status == "ready" and ((.checks.coverage.status // "ready") == "ready")' >/dev/null ||
  fail "/ready: $(printf '%s' "${ready}" | jq -c '.checks.coverage // .status')"

# One route per declared province: the first matrix corridor tagged with it and with no other
# province, else one wholly inside the declaration; none fails the check, except for Nunavut.
# Lanes are required where the matrix requires them.
for area in ${area_list}; do
  case "$(coverage_field "${area}" country)" in
    CA) matrix=${canada_matrix} ;;
    *) matrix=${north_america_matrix} ;;
  esac
  corridor=$(jq -c --arg area "${area}" --argjson declared "${expected}" --argjson registered "${registered}" '
    [.corridors[] | select(.tags | index($area))] as $tagged
    | [$tagged[] | select(.tags | index("inter-provincial") | not)]
      + [$tagged[] | select(([.tags[] | select(. as $tag | $registered | index($tag))] - $declared) == [])]
    | first // empty' "${matrix}")
  if [ -z "${corridor}" ]; then
    # Nunavut has no road between communities; the readiness probe above covers its data. Every
    # other province or state has a corridor inside it, so a missing one is a matrix or declaration error.
    [ "${area}" = nunavut ] && continue
    fail "${area}: no route case in $(basename "${matrix}") applies to this declaration"
  fi
  request=$(jq -c --argjson corridor "${corridor}" '
    {alternatives: 0, origin: .anchors[$corridor.originAnchorId].coordinate,
     destination: .anchors[$corridor.destinationAnchorId].coordinate,
     preferences: {avoidFerries: false, avoidHighways: false, avoidTolls: false, avoidUnpaved: false}}' "${matrix}")
  printf '%s' "${request}" |
    curl --fail --silent --show-error --max-time 30 --header 'content-type: application/json' \
      --data-binary @- "${base_url}/v2/routes" |
    jq -e --argjson corridor "${corridor}" '
      .degraded == false and .source.id == "valhalla-self-hosted"
      and (.routes[0].distanceMeters / 1000) >= $corridor.distanceRangeKm[0]
      and (.routes[0].distanceMeters / 1000) <= $corridor.distanceRangeKm[1]
      and ([.routes[0].steps[] | select((.lanes // []) | length > 0)] | length) >= ($corridor.minimumLaneManeuvers // 0)' >/dev/null ||
    fail "${area}: route $(printf '%s' "${corridor}" | jq -r .id) failed"
done

printf 'Coverage checks passed for %s against %s\n' "${areas}" "${base_url}"
