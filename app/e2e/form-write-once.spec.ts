import { connect, createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import {
  test,
  expect,
  ALICE,
  TEST_PG_PORT,
  createTestDashboard,
  putPage,
  uid,
} from "./fixtures";

/**
 * Counts the occurrences of `marker` in a byte stream, one that a TCP chunk
 * boundary splits included, each once.
 */
function occurrences(marker: string) {
  const needle = Buffer.from(marker);
  let tail = Buffer.alloc(0);
  return (chunk: Buffer) => {
    const seen = Buffer.concat([tail, chunk]);
    // Shorter than the marker, so no whole occurrence is counted twice.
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
 * A TCP proxy in front of PostgreSQL that drops the connection once it has
 * forwarded a statement holding `marker`, before any answer, and counts how
 * often that statement was sent.
 */
async function droppingProxy(marker: string) {
  let sent = 0;
  const sockets = new Set<Socket>();
  const server = createServer((app) => {
    const db = connect(Number(TEST_PG_PORT), "localhost");
    const marked = occurrences(marker);
    const drop = () => {
      app.destroy();
      db.destroy();
    };
    for (const socket of [app, db]) {
      sockets.add(socket);
      socket.on("error", drop);
      socket.on("close", drop);
    }
    db.pipe(app);
    app.on("data", (chunk: Buffer) => {
      db.write(chunk);
      const found = marked(chunk);
      if (found > 0) {
        sent += found;
        setTimeout(drop, 300);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return {
    port: (server.address() as AddressInfo).port,
    sent: () => sent,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

// #2803 — a 408 is re-sent by the browser itself on a reused connection, so
// one Submit wrote twice. Counted at the database's door: the browser's own
// re-send does not show in Playwright's network events.
test("a form submit whose connection drops is sent once and says it may have been saved", async ({
  page,
  authPage,
}) => {
  await authPage.login(ALICE.email, ALICE.password);
  const suffix = uid();
  const marker = `e2e_write_once_${suffix}`;
  const proxy = await droppingProxy(marker);
  let connectionId: string | undefined;
  let cleanupDashboard: (() => Promise<void>) | undefined;
  try {
    const created = await page.request.post("/api/connections", {
      data: {
        name: `write-once-${suffix}`,
        type: "postgresql",
        config: {
          uri: `postgresql://localhost:${proxy.port}`,
          username: "neoboard",
          password: "neoboard",
          database: "movies",
        },
      },
    });
    expect(created.status()).toBe(201);
    connectionId = (await created.json()).data.id as string;

    const dashboard = await createTestDashboard(
      page.request,
      `write-once-${suffix}`,
    );
    cleanupDashboard = dashboard.cleanup;
    await putPage(
      page.request,
      dashboard.id,
      [
        {
          id: "w-form",
          chartType: "form",
          connectionId,
          query: `SELECT pg_sleep(2) AS ${marker}, $param_tag AS tag`,
          settings: {
            title: "Write once",
            chartOptions: {},
            formFields: [
              {
                id: "f-tag",
                label: "Tag",
                parameterName: "tag",
                parameterType: "text",
                required: true,
              },
            ],
          },
        },
      ],
      [{ i: "w-form", x: 0, y: 0, w: 12, h: 6 }],
    );

    await page.goto(`/${dashboard.id}`);
    const submit = page.getByRole("button", { name: "Submit", exact: true });
    await expect(submit).toBeVisible({ timeout: 15_000 });
    // Requests first, so the submit goes out on a reused connection.
    await page.waitForLoadState("networkidle");
    await page.getByRole("textbox", { name: "Tag", exact: true }).fill(suffix);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/query/write"), {
        timeout: 20_000,
      }),
      submit.click(),
    ]);

    expect(proxy.sent()).toBe(1);
    expect(response.status()).toBe(503);
    await expect(
      page.getByText(
        "The write did not complete, and it may or may not have been saved. Check the data before submitting it again.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(submit).toBeEnabled();
  } finally {
    proxy.close();
    await cleanupDashboard?.();
    if (connectionId) {
      await page.request.delete(`/api/connections/${connectionId}`);
    }
  }
});
