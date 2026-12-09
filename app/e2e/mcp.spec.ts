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

    const connections = (
      await (await page.request.get("/api/connections")).json()
    ).data as Array<{ id: string; name: string }>;
    const idOf = (name: string) => connections.find((c) => c.name === name)!.id;
    const neo4jId = idOf("Movies Graph (Neo4j)");
    const pgId = idOf("Movies DB (PostgreSQL)");

    const client = new Client({ name: "e2e", version: "1.0.0" });
    try {
      // AC10: the SDK's own client completes initialize and tools/list.
      await client.connect(
        new StreamableHTTPClientTransport(new URL("/api/mcp", baseURL), {
          requestInit: { headers: { Authorization: `Bearer ${key}` } },
        }),
      );
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "get_schema",
        "list_connections",
        "list_dashboards",
        "ping",
        "run_query",
      ]);

      const listed = parsed(
        await client.callTool({ name: "list_connections", arguments: {} }),
      );
      const seen = JSON.parse(listed.text).connections as Array<{
        id: string;
        queryLanguage: string;
      }>;
      expect(seen.find((c) => c.id === neo4jId)?.queryLanguage).toBe("cypher");
      expect(seen.find((c) => c.id === pgId)?.queryLanguage).toBe("sql");

      for (const connectionId of [neo4jId, pgId]) {
        const schema = parsed(
          await client.callTool({
            name: "get_schema",
            arguments: { connectionId },
          }),
        );
        expect(schema.isError).toBe(false);
        expect(JSON.parse(schema.text).connection.id).toBe(connectionId);
      }

      const count = async (connectionId: string, query: string) =>
        parsed(
          await client.callTool({
            name: "run_query",
            arguments: { connectionId, query },
          }),
        );

      // AC8: a write is refused by the database, and nothing changed.
      const marker = `McpE2E_${uid()}`;
      const cases = [
        {
          id: neo4jId,
          countQuery: "MATCH (n) RETURN count(n) AS c",
          write: `CREATE (n:${marker})`,
        },
        {
          id: pgId,
          countQuery: "SELECT count(*) AS c FROM movies",
          write: `INSERT INTO movies (title) VALUES ('${marker}')`,
        },
      ];
      for (const c of cases) {
        const before = await count(c.id, c.countQuery);
        expect(before.isError).toBe(false);
        const refused = await count(c.id, c.write);
        expect(refused.isError).toBe(true);
        const after = await count(c.id, c.countQuery);
        expect(JSON.parse(after.text).rows).toEqual(
          JSON.parse(before.text).rows,
        );
      }

      // The default of 100 rows applies, and `limit` lowers it.
      const limited = parsed(
        await client.callTool({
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
      await client.close();
      await page.request.delete(`/api/keys/${keyId}`);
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
