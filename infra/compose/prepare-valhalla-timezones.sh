#!/bin/sh
# Writes timezones.sqlite for a Valhalla data directory from the pinned worldwide zone polygons.
#
#   ./prepare-valhalla-timezones.sh VALHALLA_DATA_DIR
#
# For a staging host with no live graph to copy the file from. Same source and conversion as
# Valhalla 3.8.2's own valhalla_build_timezones, but the archive is verified first and the image's
# tools run without a network. Kept when the file already exists. The archive's hash is the one in
# infra/offline/sources.lock.json.
set -eu

if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then
  echo "usage: $0 VALHALLA_DATA_DIR" >&2
  exit 64
fi
data_dir=$1
output=${data_dir}/timezones.sqlite
container_runtime=${CONTAINER_RUNTIME:-docker}
valhalla_image=${VALHALLA_IMAGE:-ghcr.io/valhalla/valhalla-scripted:3.8.2}
source_url=${TIMEZONES_URL:-https://github.com/evansiroky/timezone-boundary-builder/releases/download/2026b/timezones-with-oceans-1970.shapefile.zip}
expected_hash=39c8bba629d74132ec65989be6272226aa2ff8af4b443efb658b3639a76159c2

[ ! -s "${output}" ] || exit 0

working_dir=$(mktemp -d "${TMPDIR:-/tmp}/navoss-timezones.XXXXXX")
trap 'rm -rf "${working_dir}"' EXIT HUP INT TERM
curl --fail --location --retry 3 --silent --show-error --output "${working_dir}/zones.zip" "${source_url}"
hash=$(sha256sum "${working_dir}/zones.zip" | cut -d ' ' -f 1)
if [ "${hash}" != "${expected_hash}" ]; then
  echo "Time zone source hash mismatch: expected ${expected_hash}, got ${hash}." >&2
  exit 1
fi
"${container_runtime}" run --rm --network none --memory 2g --memory-swap 2g --cap-drop ALL \
  --security-opt no-new-privileges:true --user "$(id -u):$(id -g)" --workdir /work \
  --entrypoint /bin/sh --volume "${working_dir}:/work" "${valhalla_image}" -euc '
    unzip -q zones.zip
    spatialite_tool -i -shp combined-shapefile-with-oceans-1970 -d timezones.sqlite -t tz_world \
      -s 4326 -g geom -c UTF-8
    spatialite -batch timezones.sqlite \
      "SELECT CreateSpatialIndex('\''tz_world'\'', '\''geom'\''); VACUUM; ANALYZE;"
  ' >&2
[ -s "${working_dir}/timezones.sqlite" ] || { echo 'No time zone database was written.' >&2; exit 1; }
cp "${working_dir}/timezones.sqlite" "${output}.next"
mv -f "${output}.next" "${output}"
printf 'Valhalla time zones prepared: %s\n' "$(sha256sum "${output}" | cut -d ' ' -f 1)"
