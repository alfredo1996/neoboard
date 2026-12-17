import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHOWCASES } from "../showcases.mjs";
import { importOntology, resetOntology } from "../import-ontology.mjs";

const { ontologyPath } = SHOWCASES.find((s) => s.key === "model-layer");
const map = { conn_neo4j: "neo-id", conn_postgres_movies: "pg-id" };

/**
 * A stand-in for the postgres.js client that applies the importer's statements
 * to in-memory tables, keyed as the real unique constraints are. It reads the
 * statement text for its verb and table and the values by position, so it
 * checks what the importer writes, not what Postgres does with it: the
 * end-to-end seed against a real database covers that.
 */
function fakeSql(connections = []) {
  const db = { terms: new Map(), concepts: new Map(), sides: new Map() };
  let statements = 0;
  const sql = async (strings, ...v) => {
    statements++;
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    if (/^SELECT id FROM "connection"/.test(text)) {
      return connections
        .filter((c) => c.name === v[0] && c.userId === v[1])
        .map((c) => ({ id: c.id }));
    }
    if (/^INSERT INTO "ontology_term"/.test(text)) {
      const [, , connectionId, kind, key, parentKey, displayName, , hidden] = v;
      db.terms.set(JSON.stringify([connectionId, kind, key, parentKey]), {
        connectionId,
        displayName,
        hidden,
      });
      return [];
    }
    if (/^INSERT INTO "ontology_concept" /.test(text)) {
      const [id, , name, parameter] = v;
      const old = db.concepts.get(name);
      db.concepts.set(name, { id: old?.id ?? id, parameter });
      return [{ id: db.concepts.get(name).id }];
    }
    if (
      /^DELETE FROM "ontology_concept_side" .*concept_id IN \(SELECT/.test(text)
    ) {
      // Reset: values are tenant, connection, tenant, concept name.
      const conceptId =
        v[0] === "default" && v[2] === "default"
          ? db.concepts.get(v[3])?.id
          : undefined;
      for (const [k, s] of db.sides) {
        if (s.conceptId === conceptId && s.connectionId === v[1])
          db.sides.delete(k);
      }
      return [];
    }
    if (/^DELETE FROM "ontology_concept_side"/.test(text)) {
      for (const [k, s] of db.sides) {
        if (
          v[0] === "default" &&
          s.conceptId === v[1] &&
          (!/connection_id/.test(text) || s.connectionId === v[2])
        )
          db.sides.delete(k);
      }
      return [];
    }
    if (/^INSERT INTO "ontology_concept_side"/.test(text)) {
      const [, , conceptId, connectionId, entityKey, keyPropertyKey] = v;
      db.sides.set(JSON.stringify(v.slice(2)), {
        conceptId,
        connectionId,
        entityKey,
        keyPropertyKey,
      });
      return [];
    }
    if (/^DELETE FROM "ontology_term"/.test(text)) {
      if (v[0] === "default") db.terms.delete(JSON.stringify(v.slice(1)));
      return [];
    }
    throw new Error(`unexpected statement: ${text}`);
  };
  // At commit, as the deferred orphan trigger does: a concept with no side goes.
  sql.begin = async (fn) => {
    const result = await fn(sql);
    const sided = new Set([...db.sides.values()].map((s) => s.conceptId));
    for (const [name, c] of db.concepts)
      if (!sided.has(c.id)) db.concepts.delete(name);
    return result;
  };
  return { sql, db, statements: () => statements };
}

describe("importOntology (#2600)", () => {
  it("throws on an unmapped connection key before writing anything", async () => {
    const { sql, statements } = fakeSql();
    await assert.rejects(
      importOntology({
        ontologyPath,
        connectionMap: { conn_neo4j: "neo-id" },
        sql,
      }),
      /Unknown portable connection key "conn_postgres_movies"/,
    );
    assert.equal(statements(), 0);
  });

  it("writes the model: 23 + 17 terms, two concepts with a side on each connection", async () => {
    const { sql, db } = fakeSql();
    await importOntology({ ontologyPath, connectionMap: map, sql });
    const perConnection = (id) =>
      [...db.terms.values()].filter((t) => t.connectionId === id).length;
    assert.deepEqual(
      [perConnection("neo-id"), perConnection("pg-id")],
      [23, 17],
    );
    assert.deepEqual([...db.concepts.keys()].sort(), ["Movie", "Person"]);
    for (const { id } of db.concepts.values()) {
      const on = [...db.sides.values()]
        .filter((s) => s.conceptId === id)
        .map((s) => s.connectionId);
      assert.deepEqual(on.sort(), ["neo-id", "pg-id"]);
    }
  });

  it("hides the PostgreSQL id columns", async () => {
    const { sql, db } = fakeSql();
    await importOntology({ ontologyPath, connectionMap: map, sql });
    const hidden = [...db.terms.entries()]
      .filter(([, t]) => t.hidden)
      .map(([k]) => JSON.parse(k));
    assert.deepEqual(
      hidden.map(([c, , key, parent]) => `${c} ${parent}.${key}`).sort(),
      [
        "pg-id entity:movies.id",
        "pg-id entity:people.id",
        "pg-id entity:roles.id",
      ],
    );
  });

  it("accepts a file that leaves out the optional fields", async () => {
    const { sql, db } = fakeSql();
    const bare = join(mkdtempSync(join(tmpdir(), "onto-")), "bare.json");
    writeFileSync(
      bare,
      JSON.stringify({
        format: "neoboard-ontology",
        version: 1,
        connections: [
          {
            id: "conn_neo4j",
            terms: [{ kind: "entity", key: "A", displayName: "A" }],
          },
        ],
        concepts: [],
      }),
    );
    await importOntology({ ontologyPath: bare, connectionMap: map, sql });
    // parentKey defaults to "" so the unique key holds (a NULL would let a rerun duplicate)
    assert.deepEqual(
      [...db.terms.keys()],
      [JSON.stringify(["neo-id", "entity", "A", ""])],
    );
  });

  it("leaves a same-named concept's sides on other connections alone", async () => {
    const { sql, db } = fakeSql();
    db.concepts.set("Person", { id: "mine", parameter: "p" });
    db.sides.set("theirs", { conceptId: "mine", connectionId: "user-conn" });
    await importOntology({ ontologyPath, connectionMap: map, sql });
    assert.ok(db.sides.has("theirs"));
  });

  it("leaves one row per term, concept and side when run twice", async () => {
    const { sql, db } = fakeSql();
    await importOntology({ ontologyPath, connectionMap: map, sql });
    const once = [db.terms.size, db.concepts.size, db.sides.size];
    await importOntology({ ontologyPath, connectionMap: map, sql });
    assert.deepEqual([db.terms.size, db.concepts.size, db.sides.size], once);
    assert.deepEqual(once, [40, 2, 4]);
  });
});

describe("resetOntology (#2600)", () => {
  const connections = [
    { id: "neo-id", name: "Neo4j Movies", userId: "admin" },
    { id: "pg-id", name: "PostgreSQL Movies", userId: "admin" },
    // Same name, another user's: a reset by the admin must leave it alone.
    { id: "their-neo", name: "Neo4j Movies", userId: "someone-else" },
  ];

  it("removes the file's concepts and terms and nothing on another connection", async () => {
    const { sql, db } = fakeSql(connections);
    await importOntology({ ontologyPath, connectionMap: map, sql });
    // Rows the seed did not write: a term on another connection, and on a
    // Movies connection a term the file does not name, and another concept.
    db.terms.set(JSON.stringify(["other", "entity", "Person", ""]), {
      connectionId: "other",
    });
    db.terms.set(JSON.stringify(["neo-id", "entity", "Mine", ""]), {
      connectionId: "neo-id",
    });
    db.terms.set(JSON.stringify(["their-neo", "entity", "Person", ""]), {
      connectionId: "their-neo",
    });
    db.concepts.set("Mine", { id: "mine", parameter: "mine" });
    db.sides.set("mine-side", { conceptId: "mine", connectionId: "other" });

    await resetOntology({ ontologyPath, adminId: "admin", sql });

    assert.deepEqual([...db.terms.values()].map((t) => t.connectionId).sort(), [
      "neo-id",
      "other",
      "their-neo",
    ]);
    assert.deepEqual([...db.concepts.keys()], ["Mine"]);
    assert.deepEqual([...db.sides.keys()], ["mine-side"]);
  });

  it("keeps a user's own concept of the same name, with its sides on their connections", async () => {
    const { sql, db } = fakeSql(connections);
    await importOntology({ ontologyPath, connectionMap: map, sql });
    // Person is a common name: the user had it first, with a side of their own.
    db.sides.set("theirs", {
      conceptId: db.concepts.get("Person").id,
      connectionId: "other",
    });

    await resetOntology({ ontologyPath, adminId: "admin", sql });

    assert.deepEqual([...db.concepts.keys()], ["Person"]);
    assert.deepEqual([...db.sides.keys()], ["theirs"]);
  });
});
