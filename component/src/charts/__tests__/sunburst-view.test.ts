import { describe, it, expect } from "vitest";
import { drillAfterClick, paintTree, sumValue, viewOf } from "../sunburst-view";
import { contrastRatio, legibleFill, mixColors } from "../chart-utils";
import { COLOR_PALETTES } from "../palettes";
import { HASTINGS_DARK, HASTINGS_LIGHT, SURFACE_COLOR } from "../theme";

const tree = [
  {
    name: "Home",
    children: [
      {
        name: "Furniture",
        children: [
          { name: "Desk", value: 5 },
          { name: "Chair", value: 3 },
        ],
      },
      { name: "Decor", children: [{ name: "Rug", value: 2 }] },
    ],
  },
  { name: "Audio", children: [{ name: "Headphones", value: 4 }] },
];
const card = SURFACE_COLOR.light;
const painted = paintTree(tree, HASTINGS_LIGHT, card);

describe("paintTree", () => {
  it("gives each top category its own hue and its children lighter steps", () => {
    expect(painted[0].itemStyle.color).toBe("#C47C08");
    expect(painted[1].itemStyle.color).toBe("#5B7290");
    // Children step toward the card, the first lightest-but-one.
    expect(painted[0].children![0].itemStyle.color).toBe(
      mixColors("#C47C08", card, 0.3),
    );
    expect(painted[0].children![1].itemStyle.color).toBe(
      mixColors("#C47C08", card, 0.48),
    );
  });

  it("never makes a child darker than its parent in dark, at any ring (#2703)", () => {
    const lum = (c: string) => contrastRatio(c, "#000000");
    const leaf = (name: string) => ({ name, value: 1 });
    const deep = [
      {
        name: "Top",
        children: [0, 1, 2].map((i) => ({
          name: `Mid${i}`,
          children: [leaf(`a${i}`), leaf(`b${i}`)],
        })),
      },
    ];
    const pairs: [string, string][] = [];
    const collect = (nodes: ReturnType<typeof paintTree>, parent: string) => {
      for (const n of nodes) {
        pairs.push([parent, n.itemStyle.color]);
        if (n.children) collect(n.children, n.itemStyle.color);
      }
    };
    for (const top of paintTree(deep, HASTINGS_DARK, SURFACE_COLOR.dark)) {
      collect(top.children!, top.itemStyle.color);
    }
    expect(pairs).toHaveLength(9);
    for (const [parent, child] of pairs) {
      expect(lum(child)).toBeGreaterThanOrEqual(lum(parent));
    }
  });

  it("separates segments with a gap in the card colour", () => {
    expect(painted[0].itemStyle.borderColor).toBe(card);
  });

  it("takes ink or white per segment and reaches 4.5:1 on every one", () => {
    for (const [palette, c] of [
      [HASTINGS_LIGHT, SURFACE_COLOR.light],
      [HASTINGS_DARK, SURFACE_COLOR.dark],
    ] as const) {
      const walk = (nodes: ReturnType<typeof paintTree>) => {
        for (const n of nodes) {
          expect(
            contrastRatio(n.itemStyle.color, n.label.color),
          ).toBeGreaterThanOrEqual(4.5);
          if (n.children) walk(n.children);
        }
      };
      walk(paintTree(tree, palette, c));
    }
  });

  it.each(Object.entries(COLOR_PALETTES))(
    "puts a label that reads on every top-ring hue of the %s palette",
    (_id, { colors }) => {
      for (const card of [SURFACE_COLOR.light, SURFACE_COLOR.dark]) {
        const items = colors.map((_c, i) => ({
          name: `C${i}`,
          children: [{ name: "leaf", value: 1 }],
        }));
        for (const n of paintTree(items, colors, card)) {
          expect(
            contrastRatio(n.itemStyle.color, n.label.color),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );

  it.each(["#ff0000", "#777777"])(
    "nudges an author's rule colour %s until its label reaches 4.5:1, keeping the hue",
    (rule) => {
      for (const c of [SURFACE_COLOR.light, SURFACE_COLOR.dark]) {
        const [n] = paintTree([{ name: "A", value: 1 }], [rule], c);
        expect(
          contrastRatio(n.itemStyle.color, n.label.color),
        ).toBeGreaterThanOrEqual(4.5);
        // Nudged toward the card, not swapped for another hue.
        expect(n.itemStyle.color).toBe(legibleFill(rule, c));
      }
    },
  );

  it("keeps the caller's extra keys on a node", () => {
    const out = paintTree(
      [{ name: "A", value: 1, properties: { id: 7 } } as never],
      HASTINGS_LIGHT,
      card,
    );
    expect((out[0] as unknown as { properties: unknown }).properties).toEqual({
      id: 7,
    });
  });
});

describe("viewOf", () => {
  it("keeps a cut subtree's weight when only leaves carry values", () => {
    const view = viewOf(painted, [], 2);
    // Furniture = Desk 5 + Chair 3, though its children are cut at depth 3.
    expect(view[0].children![0].value).toBe(8);
  });

  const names = (nodes: { name: string }[]) => nodes.map((n) => n.name);
  const depthOf = (nodes: { children?: unknown[] }[]): number =>
    nodes.length
      ? 1 +
        Math.max(
          0,
          ...nodes.map((n) =>
            depthOf((n.children ?? []) as { children?: unknown[] }[]),
          ),
        )
      : 0;

  it("shows two rings first", () => {
    const v = viewOf(painted, [], 2);
    expect(names(v)).toEqual(["Home", "Audio"]);
    expect(depthOf(v)).toBe(2);
  });

  it("shows every ring when asked for none to be trimmed", () => {
    expect(depthOf(viewOf(painted, [], undefined))).toBe(3);
  });

  it("drilled into a category: its subcategories and their products", () => {
    const v = viewOf(painted, ["Home"], 2);
    expect(names(v)).toEqual(["Furniture", "Decor"]);
    expect(names(v[0].children!)).toEqual(["Desk", "Chair"]);
  });

  it("drilled into a subcategory: its products", () => {
    expect(names(viewOf(painted, ["Home", "Furniture"], 2))).toEqual([
      "Desk",
      "Chair",
    ]);
  });

  it("falls back to the overview when the drilled node is gone", () => {
    expect(names(viewOf(painted, ["Nope"], 2))).toEqual(["Home", "Audio"]);
  });

  it("keeps the colour a node had in the overview", () => {
    expect(viewOf(painted, ["Home"], 2)[0].itemStyle.color).toBe(
      painted[0].children![0].itemStyle.color,
    );
  });
});

describe("drillAfterClick", () => {
  it("a category goes one level down", () => {
    expect(drillAfterClick(painted, [], ["Home"])).toEqual(["Home"]);
  });

  it("a subcategory, clicked in the overview, shows its products", () => {
    expect(drillAfterClick(painted, [], ["Home", "Furniture"])).toEqual([
      "Home",
      "Furniture",
    ]);
  });

  it("paths are relative to the drilled node", () => {
    expect(drillAfterClick(painted, ["Home"], ["Furniture"])).toEqual([
      "Home",
      "Furniture",
    ]);
  });

  it("a product has nowhere to go: the drill stays", () => {
    expect(drillAfterClick(painted, ["Home", "Furniture"], ["Desk"])).toEqual([
      "Home",
      "Furniture",
    ]);
  });
});

describe("sumValue", () => {
  it("adds leaves, and a parent without a value is its children's sum", () => {
    expect(sumValue(painted)).toBe(14);
  });

  it("a parent's own value wins when it is larger", () => {
    expect(
      sumValue([{ name: "P", value: 20, children: [{ name: "c", value: 5 }] }]),
    ).toBe(20);
  });
});
