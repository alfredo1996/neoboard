import { test, expect, ALICE, createTestDashboard, uid } from "./fixtures";

// A click action that jumps to another page must open it at the top (#2623).
// The pages are client state inside one scroll container (the shell's <main>),
// so the old offset used to carry over.
test.describe("Page switch starts at the top (#2623)", () => {
  test("a click action that navigates to another page lands at its top", async ({
    authPage,
    page,
  }) => {
    test.setTimeout(90_000);
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Page switch scroll ${uid()}`,
    );
    const md = (wid: string, text: string) => ({
      id: wid,
      chartType: "markdown",
      connectionId: "",
      query: "",
      settings: { title: text, chartOptions: { content: `## ${text}` } },
    });
    try {
      const a = Array.from({ length: 12 }, (_, i) => md(`a${i}`, `A ${i}`));
      const b = Array.from({ length: 12 }, (_, i) => md(`b${i}`, `B ${i}`));
      const table = {
        id: "jump",
        chartType: "table",
        connectionId: "conn-neo4j-001",
        query:
          "MATCH (m:Movie) RETURN m.title AS title ORDER BY m.title LIMIT 20",
        settings: {
          title: "Jump table",
          clickAction: {
            type: "set-parameter-and-navigate",
            parameterMapping: {
              parameterName: "param_page_switch",
              sourceField: "",
            },
            targetPageId: "pb",
          },
        },
      };
      const grid = (ws: { id: string }[]) =>
        ws.map((w, i) => ({ i: w.id, x: 0, y: i * 5, w: 12, h: 5 }));
      const aw = [...a, table];
      const putRes = await page.request.put(`/api/dashboards/${id}`, {
        data: {
          layoutJson: {
            version: 2,
            pages: [
              { id: "pa", title: "Long", widgets: aw, gridLayout: grid(aw) },
              { id: "pb", title: "Target", widgets: b, gridLayout: grid(b) },
            ],
          },
        },
      });
      expect(putRes.ok()).toBe(true);

      await page.goto(`/${id}`);
      const cell = page.locator("td").filter({ hasText: "Apollo 13" }).first();
      await cell.scrollIntoViewIfNeeded({ timeout: 15_000 });
      const main = page.locator("main");
      const before = await main.evaluate((m) => m.scrollTop);
      expect(before).toBeGreaterThan(200);

      await cell.click();

      await expect(
        page.getByRole("tab", { name: "Target", exact: true }),
      ).toHaveAttribute("data-state", "active");
      await expect
        .poll(() => main.evaluate((m) => m.scrollTop), { timeout: 5_000 })
        .toBe(0);
      const first = page.getByText("B 0", { exact: true }).first();
      await expect(first).toBeInViewport();
    } finally {
      await cleanup();
    }
  });
});
