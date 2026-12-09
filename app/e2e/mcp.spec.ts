import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { test, expect, ALICE, uid } from "./fixtures";

/** The text of a tool answer, parsed. */
function parsed(result: Awaited<ReturnType<Client["callTool"]>>) {
  const content = result.content as Array<{ type: string; text: string }>;
  return { isError: result.isError === true, text: content[0].text };
}

test.describe("MCP route /api/mcp (#1694)", () => {
  test("a session cookie alone is refused, an nb_ key serves the SDK client", async ({
    authPage,
    page,
    baseURL,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);

    // AC1: the browser is signed in, and still gets 401 without a key.
    const cookieOnly = await page.request.post("/api/mcp", {
      data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { Accept: "application/json, text/event-stream" },
    });
    expect(cookieOnly.status()).toBe(401);

    const minted = await page.request.post("/api/keys", {
      data: { name: `mcp ${uid()}` },
    });
    expect(minted.status()).toBe(201);
    const { id: keyId, key } = (await minted.json()).data;

    // The cleanup scope opens right after the key exists: a failed lookup below
    // must not leave it active.
    let client: Client | undefined;
    try {
      const connections = (
        await (await page.request.get("/api/connections")).json()
      ).data as Array<{ id: string; name: string }>;
      const idOf = (name: string) => {
        const found = connections.find((c) => c.name === name);
        expect(found, `seeded connection ${name}`).toBeDefined();
        return found!.id;
      };
      const neo4jId = idOf("Movies Graph (Neo4j)");
      const pgId = idOf("Movies DB (PostgreSQL)");

      client = new Client({ name: "e2e", version: "1.0.0" });
      const mcp = client;
      // AC10: the SDK's own client completes initialize and tools/list.
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL("/api/mcp", baseURL), {
          requestInit: { headers: { Authorization: `Bearer ${key}` } },
        }),
      );
      const { tools } = await mcp.listTools();
      // The five built-in tools; a tool another spec saves meanwhile (#2419)
      // is not this test's to count.
      const builtIn = tools
        .map((t) => t.name)
        .filter((n) => !n.startsWith("saved_"));
      expect(builtIn.sort()).toEqual([
        "get_schema",
        "list_connections",
        "list_dashboards",
        "ping",
        "run_query",
      ]);

      const listed = parsed(
        await mcp.callTool({ name: "list_connections", arguments: {} }),
      );
      const seen = JSON.parse(listed.text).connections as Array<{
        id: string;
        queryLanguage: string;
      }>;
      expect(seen.find((c) => c.id === neo4jId)?.queryLanguage).toBe("cypher");
      expect(seen.find((c) => c.id === pgId)?.queryLanguage).toBe("sql");

      for (const connectionId of [neo4jId, pgId]) {
        const schema = parsed(
          await mcp.callTool({
            name: "get_schema",
            arguments: { connectionId },
          }),
        );
        expect(schema.isError).toBe(false);
        expect(JSON.parse(schema.text).connection.id).toBe(connectionId);
      }

      const count = async (connectionId: string, query: string) =>
        parsed(
          await mcp.callTool({
            name: "run_query",
            arguments: { connectionId, query },
          }),
        );

      // AC8: a write is refused by the database's read-only mode, and nothing
      // changed. The seeded users can write (Postgres `neoboard` is the
      // container's superuser, Neo4j `neo4j` its admin), the Postgres insert
      // satisfies its NOT NULL and UNIQUE columns, so only the read-only
      // transaction or session can be what refuses it. The counts are scoped to
      // the marker: other specs write to the same databases while this runs.
      const marker = `McpE2E_${uid()}`;
      const cases = [
        {
          id: neo4jId,
          countQuery: `MATCH (n:${marker}) RETURN count(n) AS c`,
          write: `CREATE (n:${marker})`,
          refusal: /read access mode/i,
        },
        {
          id: pgId,
          countQuery: `SELECT count(*) AS c FROM movies WHERE title = '${marker}'`,
          write: `INSERT INTO movies (title) VALUES ('${marker}')`,
          refusal: /read-only transaction/i,
        },
      ];
      for (const c of cases) {
        const refused = await count(c.id, c.write);
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(c.refusal);
        const after = await count(c.id, c.countQuery);
        expect(after.isError).toBe(false);
        expect(Number(JSON.parse(after.text).rows[0].c)).toBe(0);
      }

      // The default of 100 rows applies, and `limit` lowers it.
      const limited = parsed(
        await mcp.callTool({
          name: "run_query",
          arguments: {
            connectionId: pgId,
            query: "SELECT * FROM movies",
            limit: 2,
          },
        }),
      );
      expect(JSON.parse(limited.text)).toMatchObject({
        rowCount: 2,
        truncated: true,
      });
    } finally {
      try {
        await client?.close();
      } finally {
        const revoked = await page.request.delete(`/api/keys/${keyId}`);
        expect(revoked.status()).toBe(200);
      }
    }
  });

  test("a wrong key answers 401", async ({ request }) => {
    const res = await request.post("/api/mcp", {
      data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: {
        Authorization: `Bearer nb_${"0".repeat(64)}`,
        Accept: "application/json, text/event-stream",
      },
    });
    expect(res.status()).toBe(401);
  });
});
