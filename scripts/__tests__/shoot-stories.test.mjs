import { describe, it, expect } from "vitest";
import {
  selectStories,
  folderName,
  viewportHeightFor,
} from "../lib/shoot-stories.mjs";

/** #2726 — --all reads Storybook's index.json; a story is never cropped. */
const index = {
  entries: {
    "charts-barchart--default": {
      id: "charts-barchart--default",
      type: "story",
      title: "Charts/BarChart",
      name: "Default",
    },
    "charts-barchart--docs": {
      id: "charts-barchart--docs",
      type: "docs",
      title: "Charts/BarChart",
      name: "Docs",
    },
    "composed-datagrid--default": {
      id: "composed-datagrid--default",
      type: "story",
      title: "Composed/DataGrid",
      name: "Default",
    },
    "kit-charts-legend--x": {
      id: "kit-charts-legend--x",
      type: "story",
      title: "Kit/Charts/Legend",
      name: "X",
    },
  },
};

describe("selectStories", () => {
  it("skips docs entries and matches the prefix on the title, not the id", () => {
    expect(selectStories(index, "Charts/").map((s) => s.id)).toEqual([
      "charts-barchart--default",
    ]);
  });

  it("returns every story when no prefix is given", () => {
    expect(selectStories(index, "").map((s) => s.id)).toEqual([
      "charts-barchart--default",
      "composed-datagrid--default",
      "kit-charts-legend--x",
    ]);
  });
});

describe("folderName", () => {
  it("turns a title with slashes into one safe folder", () => {
    expect(folderName("Charts/BarChart")).toBe("Charts-BarChart");
  });
});

describe("viewportHeightFor", () => {
  it.each([
    [440, 400, 440],
    [440, 500, 500],
  ])("viewport %i, story %i -> %i", (h, scrollHeight, expected) => {
    expect(viewportHeightFor(h, scrollHeight)).toBe(expected);
  });
});
