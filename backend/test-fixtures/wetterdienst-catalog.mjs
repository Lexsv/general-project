// Reduced from the public Wetterdienst 0.203.0 catalog. Keep the schema
// constructs involved in tool selection without duplicating the full catalog.
const text = { type: "string" };
const number = { type: "number" };
const nullable = schema => ({ anyOf: [schema, { type: "null" }] });
const array = items => ({ type: "array", items });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false,
});
const bound = nullable(number);
const limits = {
  type: "object",
  additionalProperties: { type: "array", minItems: 2, maxItems: 2, prefixItems: [bound, bound] },
};
const query = { provider: text, network: text, parameters: text };
const required = Object.keys(query);
const metadata = object({ unit: text });
const geoJson = object({ data: object({ type: { const: "FeatureCollection" } }), metadata });
const wrapped = (...anyOf) => ({
  ...object({ result: anyOf.length === 1 ? anyOf[0] : { anyOf } }),
  "x-fastmcp-wrap-result": true,
});
const row = {
  ...object({ station_id: text, temperature_air_mean_2m: nullable(number) }),
  patternProperties: { "_quality_flags$": nullable(text) },
};
const values = object({
  values: nullable(array(row)), metadata, settings: object({ limits }),
}, ["values", "metadata"]);

export const wetterdienstCatalog = [
  {
    name: "stations",
    inputSchema: object({ ...query, latitude: number, longitude: number, rank: { type: "integer", minimum: 1 } }, required),
    outputSchema: wrapped(object({ stations: array(object({ station_id: text, name: text })), metadata }), geoJson, text),
  },
  {
    name: "values",
    inputSchema: object({ ...query, station_id: text, limits: nullable(limits) }, required),
    outputSchema: wrapped(values, geoJson, text),
  },
  ...["alerts", "interpolate", "kostra", "station_ids", "statistics", "storm_cells", "summarize"].map(name => ({
    name, inputSchema: object(query, required), outputSchema: wrapped(object({ data: array(text) }), text),
  })),
  ...["auth", "history", "issues", "providers"].map(name => ({
    name, inputSchema: object({}),
    outputSchema: { ...object({ status: nullable(text) }), "x-fastmcp-top-level-schema": name },
  })),
  {
    name: "coverage", inputSchema: object({}),
    outputSchema: { type: "object", propertyNames: { enum: ["dwd"] }, additionalProperties: array(text) },
  },
  { name: "glossary", inputSchema: object({}), outputSchema: wrapped(array(text)) },
];

export const stationsResult = { result: { stations: [{ station_id: "fixture-1", name: "Berlin fixture" }], metadata: { unit: "°C" } } };
export const valuesResult = {
  result: {
    values: [{ station_id: "fixture-1", temperature_air_mean_2m: 9, temperature_air_mean_2m_quality_flags: null }],
    metadata: { unit: "°C" },
    settings: { limits: { temperature_air_mean_2m: [null, 40] } },
  },
};
