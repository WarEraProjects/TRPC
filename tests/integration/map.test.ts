import { integrationTest, assert, isObject, client } from "./helpers/context";

integrationTest("map.getMapData", async () => {
  const value = await client.map.getMapData();

  assert(value.map.type === "Topology" && value.map.arcs.length > 0, "expected a TopoJSON topology");
  const [region] = value.map.objects.regions.geometries;
  assert(region && region.id === region.properties.regionId, "expected region geometries keyed by region id");
  assert(value.map.objects.regionLabels.geometries.every((label) => label.type === "Point"), "expected point labels");
  assert(value.innerCountriesTopo.type === "Topology", "expected the inner-countries topology");
  assert(value.overseasLinks.type === "FeatureCollection", "expected the overseas links");
  assert(!Number.isNaN(Date.parse(value.updatedAt)), "expected an updatedAt date");
});

integrationTest("map.getRegionState", async () => {
  const value = await client.map.getRegionState();

  assert(typeof value.version === "number" && typeof value.shapesVersion === "string", "expected the versions");
  assert(value.regions.length > 0, "expected regions");
  for (const region of value.regions) {
    assert(typeof region.regionId === "string", "expected a region id");
    assert(typeof region.props.countryId === "string" && typeof region.label.name === "string", "expected props and label");
  }
  assert(Array.isArray(value.attackLines), "expected attack lines");
});

integrationTest("map.getCountryShapes", async () => {
  const value = await client.map.getCountryShapes();

  assert(value.objects.countries.geometries.length > 0, "expected country geometries");
  const labels = value.objects.countryLabels.geometries;
  assert(labels.length > 0 && labels.every((label) => label.type === "Point"), "expected point labels");
  assert(value.innerCountries.type === "Topology" && value.innerCountries.arcs.length > 0, "expected a complete inner-countries topology");
  assert(isObject(value.relations), "expected relations by country");
});
