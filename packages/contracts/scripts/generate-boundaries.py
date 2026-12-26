#!/usr/bin/env python3
"""Generate the United States and Mexico boundary modules of the coverage registry.

    python3 -m venv .venv && .venv/bin/pip install shapely==2.2.0
    .venv/bin/python packages/contracts/scripts/generate-boundaries.py --cache /tmp/navoss-boundaries
    corepack pnpm exec prettier --write packages/contracts/src/coverage-data-us.ts packages/contracts/src/coverage-data-mx.ts

Sources (downloaded once into --cache; delete a file there to fetch it again):
  - US Census Bureau TIGERweb "States" (public domain): 50 states and DC, legal boundaries that
    include the states' coastal and inland waters.
  - INEGI Marco Geoestadistico (free use with attribution): 32 Mexican states, land only.
  - Natural Earth 1:10m countries (public domain): used only to keep the seaward margin below off
    Guatemala and Belize.

Every step is deterministic:
  1. Mexican coasts get a 0.01 degree (about 1 km) seaward margin, because INEGI draws the shore
     itself and a pier or beach address would otherwise fall outside. Foreign land plus 0.03
     degrees is removed from the margin, so no land border moves.
  2. Shared borders are simplified once, as shared arcs, so neighbours neither overlap nor gap.
     Douglas-Peucker bounds how far a line can move: 0.001 degrees (about 100 m) near another
     country, where the line decides who is served, and 0.004 degrees elsewhere.
  3. Coordinates are rounded to 4 decimals (about 11 m).
  4. Alaska's Aleutian islands west of 180 degrees (east longitudes) are left out: they would
     stretch Alaska's retrieval bounds around the world. A trip there is refused, not guessed.
"""
import argparse
import json
from pathlib import Path
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from shapely import make_valid
from shapely.geometry import MultiPolygon, Polygon, box, shape
from shapely.geometry.polygon import orient
from shapely.ops import linemerge, polygonize, unary_union
from shapely.strtree import STRtree

TIGER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/0"
INEGI = "https://gaia.inegi.org.mx/wscatgeo/v2/geo/mgee"
NATURAL_EARTH = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/"
    "ne_10m_admin_0_countries.geojson"
)
OUTPUT = Path(__file__).resolve().parent.parent / "src"

# Registration order: largest population first is not needed; alphabetical is reviewable.
US = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia",
    "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois",
    "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
    "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota",
    "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada",
    "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
    "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon",
    "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia",
    "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
}
# INEGI state number -> (ISO 3166-2:MX code, registry id, display name). `mexico-state` and
# `mexico-city` keep the state, the city and the country apart.
MX = {
    1: ("AGU", "aguascalientes", "Aguascalientes"),
    2: ("BCN", "baja-california", "Baja California"),
    3: ("BCS", "baja-california-sur", "Baja California Sur"),
    4: ("CAM", "campeche", "Campeche"),
    5: ("COA", "coahuila", "Coahuila"),
    6: ("COL", "colima", "Colima"),
    7: ("CHP", "chiapas", "Chiapas"),
    8: ("CHH", "chihuahua", "Chihuahua"),
    9: ("CMX", "mexico-city", "Mexico City"),
    10: ("DUR", "durango", "Durango"),
    11: ("GUA", "guanajuato", "Guanajuato"),
    12: ("GRO", "guerrero", "Guerrero"),
    13: ("HID", "hidalgo", "Hidalgo"),
    14: ("JAL", "jalisco", "Jalisco"),
    15: ("MEX", "mexico-state", "State of Mexico"),
    16: ("MIC", "michoacan", "Michoacán"),
    17: ("MOR", "morelos", "Morelos"),
    18: ("NAY", "nayarit", "Nayarit"),
    19: ("NLE", "nuevo-leon", "Nuevo León"),
    20: ("OAX", "oaxaca", "Oaxaca"),
    21: ("PUE", "puebla", "Puebla"),
    22: ("QUE", "queretaro", "Querétaro"),
    23: ("ROO", "quintana-roo", "Quintana Roo"),
    24: ("SLP", "san-luis-potosi", "San Luis Potosí"),
    25: ("SIN", "sinaloa", "Sinaloa"),
    26: ("SON", "sonora", "Sonora"),
    27: ("TAB", "tabasco", "Tabasco"),
    28: ("TAM", "tamaulipas", "Tamaulipas"),
    29: ("TLA", "tlaxcala", "Tlaxcala"),
    30: ("VER", "veracruz", "Veracruz"),
    31: ("YUC", "yucatan", "Yucatán"),
    32: ("ZAC", "zacatecas", "Zacatecas"),
}


def fetch(cache, name, url):
    path = cache / name
    if not path.exists():
        request = Request(url, headers={"User-Agent": "NavOSS boundary generator (github.com/yassinsolim/NavOSS)"})
        for attempt in range(4):
            try:
                body = urlopen(request, timeout=240).read()
                json.loads(body)
                break
            except (OSError, ValueError):
                if attempt == 3:
                    raise
                time.sleep(3)
        path.write_bytes(body)
    return json.loads(path.read_text(encoding="utf-8"))


FINE_TOLERANCE = 0.001
COARSE_TOLERANCE = 0.004


def areal(geometry):
    """The polygonal part of a geometry; validity repair can leave stray lines."""
    parts = getattr(geometry, "geoms", [geometry])
    return unary_union([part for part in parts if isinstance(part, (Polygon, MultiPolygon))])


def only_feature(collection, name):
    if len(collection.get("features", [])) != 1:
        raise ValueError(f"{name}: expected exactly one feature")
    return areal(make_valid(shape(collection["features"][0]["geometry"])))


def united_states(cache):
    states = {}
    for code in US:
        query = urlencode({
            "where": f"STUSAB='{code}'", "outFields": "GEOID,STUSAB,BASENAME", "outSR": 4326,
            "geometryPrecision": 6, "f": "geojson",
        })
        states[code] = only_feature(fetch(cache, f"us-{code}.json", f"{TIGER}/query?{query}"), code)
    states["AK"] = areal(states["AK"].intersection(box(-180, 50, -100, 75)))
    return states


def countries(cache, codes):
    found = [
        make_valid(shape(country["geometry"]))
        for country in fetch(cache, "natural-earth-countries.json", NATURAL_EARTH)["features"]
        if country["properties"]["ADM0_A3"] in codes
    ]
    if len(found) != len(codes):
        raise ValueError(f"Natural Earth: expected {', '.join(codes)}")
    return found


def mexico(cache, us):
    land = {
        number: only_feature(fetch(cache, f"mx-{number:02}.json", f"{INEGI}/{number:02}"), str(number))
        for number in MX
    }
    foreign = countries(cache, ("GTM", "BLZ")) + [us[code] for code in ("CA", "AZ", "NM", "TX")]
    keep_out = unary_union([country.buffer(0.03) for country in foreign])
    taken = unary_union(list(land.values()))
    states = {}
    for number, state in land.items():
        margin = areal(state.buffer(0.01, quad_segs=2).difference(unary_union([taken, keep_out])))
        states[number] = areal(unary_union([state, margin]))
        taken = unary_union([taken, margin])
    return states


def simplify(states, neighbours):
    """Simplifies every shared border once, then rebuilds each state from the resulting faces."""
    lines = unary_union([state.boundary for state in states.values()])
    international = unary_union([country.buffer(0.05) for country in neighbours])
    simple = []
    for part, tolerance in (
        (lines.intersection(international), FINE_TOLERANCE),
        (lines.difference(international), COARSE_TOLERANCE),
    ):
        arcs = linemerge(part)
        simple += [
            arc.simplify(tolerance, preserve_topology=False)
            for arc in getattr(arcs, "geoms", [arcs])
        ]
    # A closed arc (an island) thinner than the tolerance collapses to nothing useful.
    faces = [
        face for face in polygonize(unary_union([arc for arc in simple if arc.length > 0]))
        if face.area > 1e-5
    ]
    keys = list(states)
    tree = STRtree([states[key] for key in keys])
    members = {key: [] for key in keys}
    for face in faces:
        shares = [(states[keys[i]].intersection(face).area, keys[i]) for i in tree.query(face)]
        if not shares:
            continue
        overlap, key = max(shares, key=lambda share: share[0])
        # A face mostly outside every state is a lake, a bay or foreign land.
        if overlap > face.area / 2:
            members[key].append(face)
    return {key: areal(unary_union(parts)) for key, parts in members.items()}


def coordinates(geometry):
    polygons = geometry.geoms if isinstance(geometry, MultiPolygon) else [geometry]
    result = []
    for polygon in sorted(polygons, key=lambda part: -part.area):
        rings = []
        turned = orient(polygon)
        for ring in [turned.exterior, *turned.interiors]:
            points = []
            for x, y in ring.coords:
                point = [round(x, 4), round(y, 4)]
                if not points or points[-1] != point:
                    points.append(point)
            if len(points) >= 4:
                rings.append(points)
            elif not rings:
                break
        if rings:
            result.append(rings)
    if not result:
        raise ValueError("A state lost its whole boundary")
    return result


def module(name, header, rows):
    lines = [
        "// Generated by scripts/generate-boundaries.py. Do not edit by hand.",
        *header,
        "import type { CompactServiceArea } from './coverage.js';",
        "",
        "/** `boundary` is the MultiPolygon's `coordinates` as JSON text, parsed only when needed. */",
        f"export const {name}: readonly CompactServiceArea[] = [",
    ]
    for identifier, display, country, code, geometry in rows:
        rings = coordinates(geometry)
        points = [point for polygon in rings for ring in polygon for point in ring]
        west, east = min(p[0] for p in points), max(p[0] for p in points)
        south, north = min(p[1] for p in points), max(p[1] for p in points)
        text = json.dumps(rings, separators=(",", ":"))
        lines += [
            "  {",
            f"    id: '{identifier}',",
            f"    displayName: '{display}',",
            f"    countryCode: '{country}',",
            f"    provinceCode: '{code}',",
            f"    bounds: [{west}, {south}, {east}, {north}],",
            f"    boundary: '{text}',",
            "  },",
        ]
    lines += ["];", ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    us = united_states(args.cache)
    mx = mexico(args.cache, us)
    us_rows = [
        (US[code].lower().replace(" ", "-"), US[code], "US", code, geometry)
        for code, geometry in simplify(us, countries(args.cache, ("CAN", "MEX"))).items()
    ]
    mx_rows = [
        (MX[number][1], MX[number][2], "MX", MX[number][0], geometry)
        for number, geometry in simplify(
            mx, countries(args.cache, ("USA", "GTM", "BLZ"))
        ).items()
    ]
    for file, name, header, rows in (
        ("coverage-data-us.ts", "UNITED_STATES_AREAS",
         ["// Source: US Census Bureau, TIGERweb States (public domain)."], us_rows),
        ("coverage-data-mx.ts", "MEXICO_AREAS",
         ["// Source: INEGI, Marco Geoestadístico, with a 1 km seaward coastal margin."], mx_rows),
    ):
        path = args.output / file
        path.write_text(module(name, header, rows), encoding="utf-8", newline="\n")
        print(f"{path}: {len(rows)} areas, {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
