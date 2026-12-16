import { describe, expect, it } from "vitest";
import type { SchemaTerm } from "@neoboard/connector-sdk";
import { neo4jQueryBuilder } from "../../src/neo4j/query-builder";
import { postgresQueryBuilder } from "../../src/postgresql/query-builder";

/**
 * #2664: a filter is offered only the selectors that fit the field, so each
 * builder says what kind of value a filterable field holds. NeoBoard reads the
 * word, never the connector's own type name.
 */
const prop = (entity: string, key: string, type: string): SchemaTerm => ({
  kind: "property",
  key,
  parentKey: `entity:${entity}`,
  type,
});
const entity = (key: string): SchemaTerm => ({
  kind: "entity",
  key,
  parentKey: "",
});

const valueTypes = (
  builder: typeof neo4jQueryBuilder,
  terms: SchemaTerm[],
  start: string,
) =>
  Object.fromEntries(
    builder
      .options({ start, steps: [] }, terms)[0]
      .fields.map((f) => [f.field, f.valueType]),
  );

describe("field value types", () => {
  it("graph: reads them off the property type", () => {
    const terms = [
      entity("Movie"),
      prop("Movie", "released", "Long"),
      prop("Movie", "title", "String"),
      prop("Movie", "day", "Date"),
      prop("Movie", "seen", "DateTime"),
      prop("Movie", "ok", "Boolean"),
    ];
    expect(valueTypes(neo4jQueryBuilder, terms, "Movie")).toEqual({
      released: "number",
      title: "text",
      day: "date",
      seen: "date",
      ok: "boolean",
    });
  });

  it("table: reads them off the column type", () => {
    const terms = [
      entity("t"),
      prop("t", "n", "integer"),
      prop("t", "d", "numeric(10,2)"),
      prop("t", "s", "character varying(20)"),
      prop("t", "day", "date"),
      prop("t", "at", "timestamp without time zone"),
      prop("t", "ok", "boolean"),
      prop("t", "id", "uuid"),
    ];
    const types = valueTypes(postgresQueryBuilder, terms, "t");
    expect(types).toMatchObject({
      n: "number",
      d: "number",
      s: "text",
      day: "date",
      at: "date",
      ok: "boolean",
    });
    // A uuid is compared as the text it is written as.
    expect(types.id).toBe("text");
  });
});
