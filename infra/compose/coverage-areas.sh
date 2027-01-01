# shellcheck shell=sh
# Sourced by the staging and check scripts; the caller sets `script_dir` first. Reads
# coverage-areas.tsv, the shell's copy of the area registry in packages/contracts
# (packages/contracts/test/north-america.test.ts fails when they differ).

coverage_areas() {
  # coverage_areas ID...: one registry id per line. `canada`, `united-states`, `mexico` and
  # `north-america` stand for every area of theirs. An unknown or repeated area is an error.
  awk -F '\t' '
    BEGIN {
      group["canada"] = "CA"; group["united-states"] = "US"; group["mexico"] = "MX"
      group["north-america"] = "CA US MX"
      for (i = 2; i < ARGC; i++) { requested[++count] = ARGV[i]; ARGV[i] = "" }
    }
    /^#/ || NF < 4 { next }
    { ids[++rows] = $1; country[$1] = $2 }
    function add(id) {
      if (id in seen) { print "Area listed twice: " id >"/dev/stderr"; exit 64 }
      seen[id] = 1
      output = output id "\n"
    }
    END {
      for (i = 1; i <= count; i++) {
        id = requested[i]
        if (id in group) {
          for (row = 1; row <= rows; row++)
            if (index(" " group[id] " ", " " country[ids[row]] " ")) add(ids[row])
        } else if (id in country) add(id)
        else { print "Unknown area: " id >"/dev/stderr"; exit 64 }
      }
      printf "%s", output
    }
  ' "${script_dir}/coverage-areas.tsv" "$@"
}

coverage_field() {
  # coverage_field AREA country|code|geofabrik
  awk -F '\t' -v id="$1" -v field="$2" '
    BEGIN { column["country"] = 2; column["code"] = 3; column["geofabrik"] = 4 }
    $1 == id { print $column[field]; found = 1 }
    END { exit !found }
  ' "${script_dir}/coverage-areas.tsv"
}
