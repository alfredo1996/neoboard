import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** The editor chat's geometry (#2845), shared by the specs that open it. */

export const box = (dialog: Locator) =>
  dialog.getByRole("textbox", { name: "Ask for a chart", exact: true });
export const log = (dialog: Locator) =>
  dialog.getByRole("log", { name: "Conversation", exact: true });

export const SIZES = [
  { width: 1180, height: 820 },
  { width: 768, height: 1024 },
];

export async function rect(of: Locator) {
  const r = (await of.boundingBox())!;
  return { ...r, bottom: r.y + r.height };
}

/**
 * At both sizes the box, Send and what is sent are whole above the footer, and
 * the model picker too when there is one (#2854). `inLog` are parts of the
 * newest reply, whole where the conversation rests: at its end (#2852).
 */
export async function expectChatFits(
  page: Page,
  dialog: Locator,
  inLog: Locator[] = [],
) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect(async () => {
      const pane = await rect(dialog.getByTestId("editor-pane"));
      const footer = await rect(dialog.getByTestId("editor-footer"));
      expect(pane.bottom).toBeLessThanOrEqual(footer.y);
      for (const part of [
        log(dialog),
        box(dialog),
        dialog.getByRole("button", { name: "Send", exact: true }),
        dialog.locator("#ask-ai-sends"),
        ...(await dialog
          .getByRole("combobox", { name: "Model", exact: true })
          .all()),
      ]) {
        const at = await rect(part);
        expect(at.y).toBeGreaterThanOrEqual(pane.y);
        expect(at.bottom).toBeLessThanOrEqual(pane.bottom);
      }
      expect((await rect(log(dialog))).height).toBeGreaterThanOrEqual(160);
      expect((await rect(box(dialog))).width).toBeGreaterThanOrEqual(110);
      await log(dialog).evaluate((el) => (el.scrollTop = el.scrollHeight));
      const view = await rect(log(dialog));
      for (const part of inLog) {
        const at = await rect(part);
        expect(at.y).toBeGreaterThanOrEqual(view.y);
        expect(at.bottom).toBeLessThanOrEqual(view.bottom);
      }
    }).toPass({ timeout: 10_000 });
  }
  await page.setViewportSize(SIZES[0]);
}
