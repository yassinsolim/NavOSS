import importlib.util
import tempfile
import unittest
from pathlib import Path
from xml.sax.saxutils import quoteattr

from shapely.geometry import box

SCRIPTS = Path(__file__).resolve().parents[1]


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


search = module("offline_search", "build-search.py")
query_tool = module("offline_query", "query-search.py")

ALIASES = {"avenue": "av", "southwest": "sw"}
CATEGORIES = {("amenity", "fast_food"): ["restaurant"]}


class SearchRankingTests(unittest.TestCase):
    """The nearest match is found however many others there are, and however its name is typed."""

    def results(self, nodes, text):
        temporary = tempfile.TemporaryDirectory(prefix="navoss-offline-ranking-")
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        xml = ['<osm version="0.6">']
        for identifier, (latitude, longitude, tags) in enumerate(nodes, 1):
            xml.append(f'<node id="{identifier}" lat="{latitude}" lon="{longitude}">')
            xml.extend(f"<tag k={quoteattr(key)} v={quoteattr(value)}/>" for key, value in tags.items())
            xml.append("</node>")
        xml.append("</osm>")
        source = root / "test.osm"
        source.write_text("".join(xml), encoding="utf-8")
        database = root / "search.sqlite"
        search.build(source, database, box(-1, -1, 1, 1), SCRIPTS / "search-schema.sql", ALIASES, CATEGORIES, {"schema_version": "1"})
        return query_tool.query(database, text, None, 0, 0, 2, 3, ALIASES, SCRIPTS)

    def test_the_nearest_branch_of_a_large_chain_is_first(self):
        branch = {"amenity": "fast_food", "name": "Test Coffee"}
        nodes = [(0.5 + index * 1e-4, 0.5, branch) for index in range(450)]
        nodes.append((0.001, 0.001, {**branch, "addr:housenumber": "101", "addr:street": "9 Avenue SW", "addr:city": "Testville"}))
        for text in ("Test Coffee", "tes"):
            self.assertEqual(self.results(nodes, text)[0]["address"], "101 9 Avenue SW Testville", text)

    def test_the_nearest_house_on_a_long_street_is_first(self):
        street = {"addr:street": "17 Avenue SW"}
        nodes = [(0.5 + index * 1e-4, 0.5, {**street, "addr:housenumber": str(index + 1)}) for index in range(450)]
        nodes.append((0.001, 0.001, {**street, "addr:housenumber": "1000", "addr:city": "Testville", "addr:postcode": "T2T 0A1"}))
        self.assertEqual(self.results(nodes, "17 Avenue SW")[0]["address"], "1000 17 Avenue SW Testville T2T 0A1")

    def test_a_name_with_an_apostrophe_is_found_without_it(self):
        for name in ("McDonald's", "McDonald’s"):
            nodes = [(0.001, 0.001, {"amenity": "fast_food", "name": name})]
            for text in ("mcdonalds", "mcdonald's", "McDonald’s", "mcdonald"):
                self.assertEqual([row["name"] for row in self.results(nodes, text)], [name], text)


if __name__ == "__main__":
    unittest.main()
