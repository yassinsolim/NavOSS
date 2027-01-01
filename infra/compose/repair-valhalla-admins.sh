#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: $0 VALHALLA_DATA_DIR" >&2
  exit 64
fi

data_dir=$1
admin_db=${data_dir}/admins.sqlite
backup_db=${data_dir}/admins.pre-country-parent.sqlite
container_runtime=${CONTAINER_RUNTIME:-docker}
valhalla_image=${VALHALLA_IMAGE:-ghcr.io/valhalla/valhalla-scripted:3.8.2}
# Province and state ISO codes (coverage-areas.tsv, unique across the three countries) whose admin
# polygons must exist and be linked to their country. The deployed graph is `AB BC`; a Canada graph
# passes all thirteen codes, a North America graph every code (stage-coverage.sh).
provinces=${VALHALLA_ADMIN_PROVINCES:-AB BC}
areas_table=$(dirname "$0")/coverage-areas.tsv
CA_list= US_list= MX_list=
listed=
for province in ${provinces}; do
  case "${province}" in *[!A-Z]*) country= ;; *)
    country=$(awk -F '\t' -v code="${province}" '$3 == code && !/^#/ { print $2 }' "${areas_table}") ;;
  esac
  case " ${listed} " in
    *" ${province} "*)
      echo "Province listed twice in VALHALLA_ADMIN_PROVINCES: ${province}" >&2
      exit 64
      ;;
  esac
  listed="${listed:+${listed} }${province}"
  case "${country}" in
    CA) CA_list="${CA_list:+${CA_list}, }'${province}'" ;;
    US) US_list="${US_list:+${US_list}, }'${province}'" ;;
    MX) MX_list="${MX_list:+${MX_list}, }'${province}'" ;;
    *)
      echo "Unsupported province in VALHALLA_ADMIN_PROVINCES: ${province}" >&2
      exit 64
      ;;
  esac
done
if [ -z "${listed}" ]; then
  echo 'VALHALLA_ADMIN_PROVINCES lists no province.' >&2
  exit 64
fi

if [ ! -d "${data_dir}" ] || [ ! -f "${admin_db}" ]; then
  echo "Valhalla admin database not found: ${admin_db}" >&2
  exit 1
fi

if ! command -v "${container_runtime}" >/dev/null 2>&1; then
  echo "Container runtime not found: ${container_runtime}" >&2
  exit 1
fi

working_dir=$(mktemp -d "${TMPDIR:-/tmp}/navoss-valhalla-admins.XXXXXX")
trap 'rm -rf "${working_dir}"' EXIT HUP INT TERM
cp -p "${admin_db}" "${working_dir}/admins.sqlite"

run_spatialite() {
  "${container_runtime}" run --rm \
    --network none \
    --memory 1g \
    --memory-swap 1g \
    --read-only \
    --tmpfs /tmp:size=16m,mode=1777 \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --user "$(id -u):$(id -g)" \
    --entrypoint spatialite \
    --volume "${working_dir}:/custom_files" \
    "${valhalla_image}" \
    -batch -noheader -list /custom_files/admins.sqlite "$1"
}

for province in ${provinces}; do
  rows=$(run_spatialite "SELECT COUNT(*) FROM admins WHERE admin_level = 4 AND iso_code = '${province}';" | tr -d '\r\n')
  case "${rows}" in
    '' | *[!0-9]*)
      echo "Unexpected Valhalla admin preflight result for ${province}: ${rows}" >&2
      exit 1
      ;;
  esac
  if [ "${rows}" -lt 1 ]; then
    echo "Expected a ${province} admin polygon." >&2
    exit 1
  fi
done

repair_country() {
  # repair_country ISO NAME LANGUAGE SUPPORTED_LANGUAGES_SQL CODES: links the listed provinces to
  # their country, creating it from their union when the extract had no complete country boundary.
  country=$1
  country_name=$2
  language=$3
  supported_languages=$4
  province_list=$5
  [ -n "${province_list}" ] || return 0
  codes=$(printf '%s' "${province_list}" | tr -d "',")

  preflight=$(run_spatialite "
  SELECT
    (SELECT COUNT(*) FROM admins WHERE admin_level = 4 AND iso_code IN (${province_list})),
    (SELECT COUNT(*) FROM admins WHERE admin_level = 2 AND iso_code = '${country}'),
    (SELECT COUNT(*) FROM admins
      WHERE admin_level = 4 AND iso_code IN (${province_list})
        AND (geom IS NULL OR ST_IsValid(geom) <> 1 OR GeometryType(geom) <> 'MULTIPOLYGON'));
  " | tr -d '\r\n')

  case "${preflight}" in
    '' | *[!0-9'|']*)
      echo "Unexpected Valhalla admin preflight result: ${preflight}" >&2
      exit 1
      ;;
  esac

  IFS='|' read -r state_rows country_rows invalid_state_rows <<EOF
${preflight}
EOF

  if [ "${country_rows}" -gt 1 ]; then
    echo "Expected at most one ${country_name} parent, found ${country_rows}." >&2
    exit 1
  fi
  if [ "${invalid_state_rows}" -ne 0 ]; then
    echo "Found ${invalid_state_rows} invalid admin polygons for ${codes}." >&2
    exit 1
  fi

  run_spatialite "
  BEGIN IMMEDIATE;
  INSERT INTO admins (
    admin_level,
    iso_code,
    parent_admin,
    name,
    name_en,
    drive_on_right,
    allow_intersection_names,
    default_language,
    supported_languages,
    geom
  )
  SELECT
    2,
    '${country}',
    NULL,
    '${country_name}',
    '${country_name}',
    COALESCE(MAX(drive_on_right), 1),
    COALESCE(MAX(allow_intersection_names), 0),
    '${language}',
    ${supported_languages},
    ST_MakeValid(CastToMulti(ST_Union(geom)))
  FROM admins
  WHERE admin_level = 4 AND iso_code IN (${province_list})
  HAVING NOT EXISTS (
    SELECT 1 FROM admins WHERE admin_level = 2 AND iso_code = '${country}'
  );
  UPDATE admins
  SET parent_admin = (
    SELECT rowid FROM admins
    WHERE admin_level = 2 AND iso_code = '${country}'
  )
  WHERE admin_level = 4 AND iso_code IN (${province_list});
  COMMIT;
  " >/dev/null

  postflight=$(run_spatialite "
  SELECT
    (SELECT COUNT(*) FROM admins WHERE admin_level = 2 AND iso_code = '${country}'),
    (SELECT COUNT(*) FROM admins state JOIN admins country ON country.rowid = state.parent_admin
      WHERE state.admin_level = 4 AND state.iso_code IN (${province_list}) AND country.iso_code = '${country}'),
    (SELECT COUNT(*) FROM admins
      WHERE admin_level = 2 AND iso_code = '${country}'
        AND (geom IS NULL OR ST_IsValid(geom) <> 1 OR GeometryType(geom) <> 'MULTIPOLYGON')),
    (SELECT COUNT(*) FROM admins state JOIN admins country ON country.rowid = state.parent_admin
      WHERE state.admin_level = 4 AND state.iso_code IN (${province_list})
        AND ST_Covers(country.geom, state.geom) <> 1);
  " | tr -d '\r\n')

  case "${postflight}" in
    '' | *[!0-9'|']*)
      echo "Unexpected Valhalla admin postflight result: ${postflight}" >&2
      exit 1
      ;;
  esac

  IFS='|' read -r country_rows linked_state_rows invalid_country_rows uncovered_state_rows <<EOF
${postflight}
EOF

  if [ "${country_rows}" -ne 1 ] || \
    [ "${linked_state_rows}" -ne "${state_rows}" ] || \
    [ "${invalid_country_rows}" -ne 0 ] || \
    [ "${uncovered_state_rows}" -ne 0 ]; then
    echo "Valhalla admin repair failed validation: ${postflight}" >&2
    exit 1
  fi
  linked="${linked:+${linked}; }${linked_state_rows} province rows (${codes}) linked to ${country_name}"
}

linked=
repair_country CA Canada en "'en - fr'" "${CA_list}"
repair_country US 'United States' en NULL "${US_list}"
repair_country MX Mexico es NULL "${MX_list}"

if [ ! -e "${backup_db}" ]; then
  # Renamed into place, so an interrupted copy is never kept as the rollback database.
  cp -p "${admin_db}" "${backup_db}.next"
  mv -f "${backup_db}.next" "${backup_db}"
fi

replacement_db=${admin_db}.next
cp -p "${working_dir}/admins.sqlite" "${replacement_db}"
mv -f "${replacement_db}" "${admin_db}"

printf 'Valhalla admins repaired: %s.\n' "${linked}"
