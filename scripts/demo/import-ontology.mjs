/**
 * Writes a showcase's model (terms and concepts) into the metadata database.
 *
 * The app's importer (`planImport`/`writePlan` in
 * `app/src/lib/ontology/import-export.ts`) is TypeScript and sits behind a
 * signed-in route, so the seed, plain ESM talking SQL, cannot call it (#2600).
 * This reads the same `neoboard-ontology` v1 file and writes the same rows.
 * `scripts/__tests__/seed-showcase-schema.test.ts` checks the shipped file
 * against the app's parser, so the two stay in step where the demo exercises
 * them.
 *
 * Connection ids in the file are the portable keys of `buildConnectionMap()`.
 * Terms are upserted on their unique key, a concept on its name with its sides
 * replaced, so a second run adds nothing.
 */

import { readFileSync } from "fs";
import { randomUUID } from "crypto";

// The tenant `upsertDashboard` in seed-demo.mjs inserts into.
const TENANT = "default";

function readModel(ontologyPath) {
  const file = JSON.parse(readFileSync(ontologyPath, "utf8"));
  if (file.format !== "neoboard-ontology" || file.version !== 1) {
    throw new Error(`${ontologyPath}: not a neoboard-ontology v1 file`);
  }
  // The app's parser fills these in; a NULL parent_key would slip past the unique key.
  for (const c of file.connections) {
    for (const t of c.terms) {
      t.parentKey ??= "";
      t.description ??= "";
      t.hidden ??= false;
    }
  }
  for (const c of file.concepts) c.description ??= "";
  return file;
}

/** The real id for a portable key; throws on an unmapped one, as importShowcase does. */
function mapKey(connectionMap, key) {
  const id = connectionMap[key];
  if (id === undefined) {
    throw new Error(
      `Unknown portable connection key "${key}" — valid keys: ${Object.keys(connectionMap).join(", ")}`,
    );
  }
  return id;
}

/**
 * @param {object} args
 * @param {string} args.ontologyPath  A `scripts/demo/*-model.json` file
 * @param {Record<string,string>} args.connectionMap  Portable key → real connection id
 * @param {object} args.sql  postgres client
 */
export async function importOntology({ ontologyPath, connectionMap, sql }) {
  const file = readModel(ontologyPath);
  // Resolve every key first: nothing is written for a file with an unmapped one.
  const terms = file.connections.flatMap((c) => {
    const connectionId = mapKey(connectionMap, c.id);
    return c.terms.map((t) => ({ connectionId, ...t }));
  });
  const concepts = file.concepts.map((c) => ({
    ...c,
    sides: c.sides.map((s) => ({
      ...s,
      connectionId: mapKey(connectionMap, s.connectionId),
    })),
  }));

  await sql.begin(async (tx) => {
    for (const t of terms) {
      await tx`
        INSERT INTO "ontology_term" (id, tenant_id, connection_id, kind, key, parent_key, display_name, description, hidden)
        VALUES (${randomUUID()}, ${TENANT}, ${t.connectionId}, ${t.kind}, ${t.key}, ${t.parentKey}, ${t.displayName}, ${t.description}, ${t.hidden})
        ON CONFLICT ON CONSTRAINT ontology_term_tenant_connection_term_unique
        DO UPDATE SET display_name = EXCLUDED.display_name, description = EXCLUDED.description, hidden = EXCLUDED.hidden, updated_at = NOW()
      `;
    }
    for (const c of concepts) {
      const [{ id }] = await tx`
        INSERT INTO "ontology_concept" (id, tenant_id, name, parameter, description)
        VALUES (${randomUUID()}, ${TENANT}, ${c.name}, ${c.parameter}, ${c.description})
        ON CONFLICT ON CONSTRAINT ontology_concept_tenant_name_unique
        DO UPDATE SET parameter = EXCLUDED.parameter, description = EXCLUDED.description
        RETURNING id
      `;
      // Deleting and re-inserting the sides in one transaction keeps the
      // concept: the orphan trigger that drops a sideless one is deferred to commit.
      // Only the Movies connections' sides: a user's own concept of the same name
      // keeps its sides on their connections.
      for (const connectionId of new Set(c.sides.map((s) => s.connectionId))) {
        await tx`DELETE FROM "ontology_concept_side" WHERE tenant_id = ${TENANT} AND concept_id = ${id} AND connection_id = ${connectionId}`;
      }
      for (const s of c.sides) {
        await tx`
          INSERT INTO "ontology_concept_side" (id, tenant_id, concept_id, connection_id, entity_key, key_property_key)
          VALUES (${randomUUID()}, ${TENANT}, ${id}, ${s.connectionId}, ${s.entityKey}, ${s.keyPropertyKey})
        `;
      }
    }
  });
}

/**
 * Removes what `importOntology` wrote, on the connections the file names that
 * `adminId` owns: its concepts' sides and its terms by key. A concept left with
 * no side is dropped at commit by the orphan trigger (migration 0010), so the
 * demo's concepts go, and a user's own concept of the same name keeps its sides
 * on their connections. Anything else on those connections stays.
 */
export async function resetOntology({ ontologyPath, adminId, sql }) {
  const file = readModel(ontologyPath);
  await sql.begin(async (tx) => {
    for (const c of file.connections) {
      const rows =
        await tx`SELECT id FROM "connection" WHERE name = ${c.name} AND "userId" = ${adminId}`;
      for (const { id } of rows) {
        for (const { name } of file.concepts) {
          await tx`
            DELETE FROM "ontology_concept_side"
            WHERE tenant_id = ${TENANT} AND connection_id = ${id}
              AND concept_id IN (SELECT id FROM "ontology_concept" WHERE tenant_id = ${TENANT} AND name = ${name})
          `;
        }
        for (const t of c.terms) {
          await tx`
            DELETE FROM "ontology_term"
            WHERE tenant_id = ${TENANT} AND connection_id = ${id} AND kind = ${t.kind} AND key = ${t.key} AND parent_key = ${t.parentKey}
          `;
        }
      }
    }
  });
}
