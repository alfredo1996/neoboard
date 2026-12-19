import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// A chip's label waits on the selector's seed query. After a click that opens
// another page, that query must not queue behind the cards still loading on
// the page the click came from (#2733): the browser runs four /api/query calls
// at once, and a visited page stays mounted. Asserted by order, not by clock.

const SLOW = "UNWIND range(1,250000000) AS i RETURN sum(i) AS v";
const connectionId = "conn-neo4j-001";

test("a clicked chip's seed query starts before the cards still waiting on the page it left (#2733)", async ({
  page,
  authPage,
}) => {
  test.setTimeout(120_000);
  await authPage.login(ALICE.email, ALICE.password);
  const { id, cleanup } = await createTestDashboard(
    page.request,
    `Chip priority ${uid()}`,
  );
  try {
    const slow = Array.from({ length: 8 }, (_, i) => ({
      id: `slow${i}`,
      chartType: "table",
      connectionId,
      query: `${SLOW} // ${i}`,
      settings: { title: `Slow ${i}`, chartOptions: {} },
    }));
    const selector = {
      id: "g-person",
      chartType: "parameter-select",
      connectionId,
      query: "",
      settings: {
        title: "Person",
        chartOptions: {
          parameterType: "select",
          parameterName: "person",
          seedQuery:
            "UNWIND range(1,3) AS i RETURN 'id' + i AS value, 'Label ' + i AS label",
        },
      },
    };
    const table = {
      id: "g-table",
      chartType: "table",
      connectionId,
      query:
        "UNWIND range(1,5) AS i RETURN 'id' + i AS id, 'Name ' + i AS Name",
      settings: {
        title: "People",
        chartOptions: { hiddenColumns: ["id"], enablePagination: false },
        clickAction: {
          type: "set-parameter-and-navigate",
          rules: [
            {
              id: "r1",
              triggerColumn: "Name",
              valueColumn: "id",
              type: "set-parameter-and-navigate",
              targetPageId: "p2",
              parameterMapping: { parameterName: "person", sourceField: "id" },
            },
          ],
        },
      },
    };
    const tile = (w: { id: string }, i: number) => ({
      i: w.id,
      x: (i % 3) * 4,
      y: 8 + Math.floor(i / 3) * 4,
      w: 4,
      h: 4,
    });
    const res = await page.request.put(`/api/dashboards/${id}`, {
      data: {
        layoutJson: {
          version: 2,
          pages: [
            {
              id: "p1",
              title: "One",
              widgets: [table, ...slow],
              gridLayout: [
                { i: "g-table", x: 0, y: 0, w: 12, h: 8 },
                ...slow.map(tile),
              ],
            },
            {
              id: "p2",
              title: "Two",
              widgets: [selector],
              gridLayout: [{ i: "g-person", x: 0, y: 0, w: 4, h: 3 }],
            },
          ],
        },
      },
    });
    expect(res.ok()).toBe(true);
    // Listen before the page loads, so every dispatch is seen in order.
    const sent: string[] = [];
    page.on("request", (r) => {
      if (!r.url().includes("/api/query")) return;
      const m = /"widgetId":"([^"]+)"/.exec(r.postData() ?? "");
      if (m) sent.push(m[1]);
    });
    await page.goto(`/${id}`);
    const name2 = page.getByRole("button", { name: "Name 2", exact: true });
    await expect(name2).toBeVisible({ timeout: 15_000 });
    // The four slots are full: fewer than the nine page-A queries went out,
    // so cards are still waiting in the browser queue when the click happens.
    await expect
      .poll(() => sent.length, { timeout: 15_000 })
      .toBeGreaterThan(3);
    const beforeClick = sent.length;
    expect(beforeClick).toBeLessThan(9);
    await name2.click();
    await expect(
      page.getByText("Person: Label 2", { exact: true }),
    ).toBeVisible({
      timeout: 60_000,
    });
    const seedAt = sent.indexOf("g-person");
    expect(seedAt).toBeGreaterThanOrEqual(0);
    // No card dispatched after the click may start ahead of the seed.
    expect(sent.slice(beforeClick, seedAt)).toEqual([]);
  } finally {
    await cleanup();
  }
});
