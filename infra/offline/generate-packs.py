#!/usr/bin/env python3
"""Generate the North America download footprints (north-america.geojson) from packs.json.

Two kinds of pack, both limited to land the pinned Geofabrik extracts hold:
- a region pack is one or more whole extracts (a state, a province, or a group of them);
- a metro pack is a box around one metropolitan area, buffered like every other core
  (`overlapMeters`) and cut from every extract the buffered box touches.

Run in a virtual environment with shapely and pyproj (README.md, "North America packs"). The
Alberta and British Columbia partition stays in definitions.json and generate-regions.py.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path

from pyproj import Transformer
from shapely.geometry import box, mapping
from shapely.ops import transform, unary_union

_spec = importlib.util.spec_from_file_location(
    "generate_regions", Path(__file__).with_name("generate-regions.py"))
regions = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(regions)


def read_sources(source_dir, extracts):
    """Extract path to boundary, for every extract that pins one."""
    boundaries = {}
    for path, extract in extracts.items():
        checksum = extract.get("polySha256")
        if checksum is None:
            continue
        source = source_dir / f"{path.rsplit('/', 1)[-1]}.poly"
        if hashlib.sha256(source.read_bytes()).hexdigest() != checksum:
            raise ValueError(f"Boundary checksum mismatch: {source.name}")
        boundaries[path] = regions.read_poly(source)
    return boundaries


def buffer_metres(geometry, metres):
    """A metre-based buffer in a projection centred on the shape itself."""
    centre = geometry.centroid
    local = f"+proj=aeqd +lat_0={centre.y:.4f} +lon_0={centre.x:.4f} +datum=WGS84 +units=m"
    to_metres = Transformer.from_crs(4326, local, always_xy=True).transform
    to_degrees = Transformer.from_crs(local, 4326, always_xy=True).transform
    return transform(to_degrees, transform(to_metres, geometry).buffer(metres, quad_segs=8))


def footprint(pack, boundaries, overlap_metres):
    """The pack's download area and the extracts it is cut from."""
    if pack["kind"] == "region":
        area = unary_union([boundaries[path] for path in pack["boundaries"]])
        if "clip" in pack:
            area = area.intersection(box(*pack["clip"]))
        return area, pack.get("extracts", pack["boundaries"])
    core = box(*pack["bounds"])
    buffered = buffer_metres(core, overlap_metres)
    extracts = [path for path, boundary in boundaries.items() if boundary.intersects(buffered)]
    if not extracts:
        raise ValueError(f"No extract holds {pack['id']}")
    return buffered.intersection(unary_union([boundaries[path] for path in extracts])), extracts


def generate(source_dir, catalog):
    boundaries = read_sources(source_dir, catalog["extracts"])
    features = []
    for pack in catalog["packs"]:
        area, extracts = footprint(pack, boundaries, catalog["overlapMeters"])
        unknown = [path for path in extracts if path not in catalog["extracts"]]
        if unknown:
            raise ValueError(f"Unpinned extract in {pack['id']}: {unknown}")
        area = regions.multipolygon(regions.multipolygon(area).simplify(0.00001, preserve_topology=True))
        if area.is_empty or not area.is_valid:
            raise ValueError(f"Invalid footprint: {pack['id']}")
        features.append({
            "type": "Feature",
            "properties": {
                "id": pack["id"], "name": pack["name"],
                # A region pack ends at its state or province line; only a metro box is widened.
                "overlapMeters": catalog["overlapMeters"] if pack["kind"] == "metro" else 0,
                "bounds": list(area.bounds), "bulk": True, "extracts": extracts,
                "source": catalog["boundarySource"], "license": catalog["boundaryLicense"],
                "sourceDate": catalog["sourceDate"],
            },
            "geometry": mapping(area),
        })
    return {"type": "FeatureCollection", "features": features}


def main():
    here = Path(__file__).parent / "regions"
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--packs", type=Path, default=here / "packs.json")
    parser.add_argument("--sources", type=Path, default=here / "sources")
    parser.add_argument("--output", type=Path, default=here / "north-america.geojson")
    args = parser.parse_args()
    collection = generate(args.sources, json.loads(args.packs.read_text()))
    args.output.write_text(json.dumps(collection, separators=(",", ":")) + "\n", newline="\n")


if __name__ == "__main__":
    main()
