import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { getNeo4jAuth, NEO4J_TEST_CONNECTION_CONFIG } from "../utils/setup";
import { Neo4jConnectionModule } from "../../src/neo4j/Neo4jConnectionModule";

/** Bolt's COMMIT, framed: a two-byte chunk holding the empty struct 0x12. */
const COMMIT = Buffer.from([0x00, 0x02, 0xb0, 0x12, 0x00, 0x00]);

/**
 * Counts the occurrences of `pattern` in a byte stream, one that a TCP chunk
 * boundary splits included, each once.
 */
function occurrences(pattern: string | Buffer) {
  const needle = Buffer.from(pattern);
  let tail = Buffer.alloc(0);
  return (chunk: Buffer) => {
    const seen = Buffer.concat([tail, chunk]);
    // Shorter than the pattern, so no whole occurrence is counted twice.
    tail = seen.subarray(Math.max(0, seen.length - needle.length + 1));
    let found = 0;
    for (
      let at = seen.indexOf(needle);
      at >= 0;
      at = seen.indexOf(needle, at + 1)
    )
      found += 1;
    return found;
  };
}

/**
 * A TCP proxy in front of Neo4j that drops the client once it has forwarded a
 * chunk holding `dropAfter`, so no answer comes back, and counts how often a
 * chunk holding `statement` was sent. The server's side stays open: it goes on
 * with what it received.
 */
async function droppingProxy(statement: string, dropAfter: string | Buffer) {
  const target = new URL(getNeo4jAuth().uri);
  const sockets = new Set<Socket>();
  let sent = 0;
  const server = createServer((app) => {
    const db = connect(Number(target.port), target.hostname);
    const statements = occurrences(statement);
    const drops = occurrences(dropAfter);
    for (const socket of [app, db]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
    }
    db.on("data", (chunk) => {
      if (!app.destroyed) app.write(chunk);
    });
    app.on("data", (chunk: Buffer) => {
      db.write(chunk);
      sent += statements(chunk);
      if (drops(chunk) > 0) app.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return {
    uri: `bolt://localhost:${(server.address() as AddressInfo).port}`,
    sent: () => sent,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

/** #2803: a write whose connection drops is sent once, never run again. */
describe("Neo4j write over a dropped connection (#2803)", () => {
  const direct = new Neo4jConnectionModule(getNeo4jAuth());

  afterAll(async () => {
    await direct.close();
  });

  const count = async (label: string) => {
    const session = direct.getDriver().session();
    try {
      const res = await session.run(`MATCH (n:${label}) RETURN count(n) AS n`);
      return res.records[0].get("n").toNumber() as number;
    } finally {
      await session.close();
    }
  };

  it.each([
    { after: "the statement", commitSent: false, saved: 0 },
    { after: "COMMIT, before its answer", commitSent: true, saved: 1 },
  ])(
    "dropped after $after: sent once, $saved node(s), and a failure",
    async ({ commitSent, saved }) => {
      const label = `WriteOnce_${commitSent ? "commit" : "run"}_${Date.now()}`;
      const proxy = await droppingProxy(label, commitSent ? COMMIT : label);
      const connection = new Neo4jConnectionModule({
        ...getNeo4jAuth(),
        uri: proxy.uri,
      });
      const onSuccess = jest.fn();
      const onFail = jest.fn();
      try {
        await connection.runQuery(
          { query: `CREATE (n:${label}) RETURN n`, params: {} },
          { onSuccess, onFail },
          { ...NEO4J_TEST_CONNECTION_CONFIG, accessMode: "WRITE" },
        );
        // The server commits on its own clock once the client is gone.
        await new Promise((r) => setTimeout(r, 1000));

        expect(await count(label)).toBe(saved);
        expect(proxy.sent()).toBe(1);
        expect(onSuccess).not.toHaveBeenCalled();
        // What the API route reads to say "may or may not have been saved".
        expect(onFail.mock.calls[0][0].classification).toMatchObject({
          type: "CONNECTION",
          transient: false,
        });
      } finally {
        await connection.close();
        proxy.close();
      }
    },
    40_000,
  );
});
