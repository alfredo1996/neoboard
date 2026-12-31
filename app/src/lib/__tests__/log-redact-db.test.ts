import path from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle } from "drizzle-orm/postgres-js";
import pino from "pino";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { migrateWithLock } from "@/lib/db/migrate.mjs";
import { users } from "@/lib/db/schema";
import { buildOptions } from "@/lib/logger";

/** A hand-built error proves only the hand-built error (#2862). Needs Docker. */
describe("a real failed insert, through the real logger", () => {
  it("leaves the inserted values out of the line", async () => {
    const container = await new PostgreSqlContainer(
      "postgres:16-alpine",
    ).start();
    const url = container.getConnectionUri();
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrateWithLock(
        url,
        path.resolve(__dirname, "../../../drizzle/migrations"),
      );
      const db = drizzle(client);
      const row = {
        name: "Zq",
        email: "planted.zq9@example.test",
        passwordHash: "$2b$12$Zq9PlantedHashXv7Km2",
        tenantId: "default",
      };
      await db.insert(users).values(row);
      const err: unknown = await db
        .insert(users)
        .values(row)
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      // What the line would hold without the redactor.
      expect(err).toBeInstanceOf(DrizzleQueryError);
      expect((err as Error).message).toContain(row.passwordHash);

      let written = "";
      const log = pino(buildOptions(), {
        write: (chunk: string) => {
          written += chunk;
        },
      });
      log.error({ err }, "insert_failed");

      expect(written).not.toContain("Zq9PlantedHash");
      expect(written).not.toContain("planted.zq9");
      expect(written).toContain('Failed query: insert into \\"user\\"');
      expect(written).toContain("duplicate key value violates");
      expect(JSON.parse(written).err).toMatchObject({
        type: "DrizzleQueryError",
        code: "23505",
      });
    } finally {
      await client.end();
      await container.stop();
    }
  }, 120_000);
});
