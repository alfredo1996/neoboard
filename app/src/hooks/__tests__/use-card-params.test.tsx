// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, renderHook } from "@testing-library/react";
import { MarkdownWidget } from "@neoboard/components";
import { substituteMarkdownParams, useCardParams } from "../use-card-params";
import { useParameterStore } from "@/stores/parameter-store";

afterEach(() => {
  cleanup();
  useParameterStore.setState({ parameters: {} });
});

/** What the card draws: the real widget over the substituted template. */
function draw(template: string, values: Record<string, string>) {
  const params = Object.fromEntries(
    Object.entries(values).map(([k, v]) => [`param_${k}`, v]),
  );
  const { container } = render(
    <MarkdownWidget content={substituteMarkdownParams(template, params)} />,
  );
  return {
    text: container.textContent?.replaceAll("\u200b", ""),
    links: [...container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    ),
    images: [...container.querySelectorAll("img")].map((i) =>
      i.getAttribute("src"),
    ),
    blocks: [
      ...container.querySelectorAll("h1,h2,pre,table,ul,ol,hr,blockquote"),
    ].length,
  };
}

const evil = "@evil.example";

describe("substituteMarkdownParams (#2723)", () => {
  it.each<[string, string, Record<string, string>, string[]]>([
    [
      "a dashboard link",
      "[o](/d1?param_x=$param_x)",
      { x: "North West" },
      ["/d1?param_x=North%20West"],
    ],
    [
      "a whole address",
      "[o]($param_x)",
      { x: "https://example.com/a (1)#b c" },
      ["https://example.com/a%20%281%29#b%20c"],
    ],
    [
      "a value in a path",
      "[o](/$param_x)",
      { x: "/evil.example" },
      ["/%2Fevil.example"],
    ],
    [
      "a backslash in a path",
      "[o](/$param_x)",
      { x: "\\evil.example" },
      ["/%5Cevil.example"],
    ],
    [
      "a space and a parenthesis in a path and a fragment",
      "[o](/a/$param_x#$param_x)",
      { x: "b (c)" },
      ["/a/b%20%28c%29#b%20%28c%29"],
    ],
    [
      "a value after a host",
      "[o](https://good.example$param_x)",
      { x: evil },
      ["https://good.example%40evil.example"],
    ],
    [
      "a second value after a whole address",
      "[o]($param_a$param_b)",
      { a: "https://good.example", b: evil },
      ["https://good.example%40evil.example"],
    ],
    [
      "a value after a parenthesis in the address",
      "[o](https://good.example$param_x/(a)",
      { x: evil },
      ["https://good.example%40evil.example/(a"],
    ],
    [
      "an empty value that would leave two slashes",
      "[o](/$param_a/$param_b)",
      { a: "", b: "evil.example" },
      ["/evil.example"],
    ],
    [
      "a link after an unclosed parenthesis",
      "[a](see [b]($param_x)",
      { x: "https://example.com" },
      ["https://example.com"],
    ],
  ])("links %s", (_n, template, values, links) => {
    expect(draw(template, values).links).toEqual(links);
  });

  it.each<[string, string]>([
    ["a value in a path", "![i](/$param_x.png)"],
    ["a value after a space in the address", "![i]( /$param_x.png)"],
  ])("keeps an image on this host: %s", (_n, template) => {
    expect(draw(template, { x: "/evil.example" }).images[0]).toMatch(
      /^ ?\/%2Fevil\.example\.png$/,
    );
  });

  const bad = "https://evil.example";

  it.each<[string, string, Record<string, string>]>([
    ["two values", "$param_a$param_b", { a: "[Sign in]", b: `(${bad})` }],
    [
      "two values as an image",
      "$param_a$param_b",
      { a: "![p]", b: `(${bad})` },
    ],
    [
      "a value before a parenthesis",
      "$param_a($param_b)",
      { a: "[s]", b: bad },
    ],
    ["a value in brackets", "[$param_a]$param_b", { a: "s", b: `(${bad})` }],
    ["a bracket alone", "[s$param_a(" + bad + ")", { a: "]" }],
    ["a parenthesis alone", "[s]$param_a" + bad + ")", { a: "(" }],
    ["an opening template", "[$param_a](", { a: `](${bad})` }],
    ["a closing template", "$param_a]($param_b)", { a: "plain", b: bad }],
    [
      "a value closing a link the template left open",
      "[o](/$param_a",
      { a: "/evil.example)" },
    ],
    [
      "a value closing a link left open on its line",
      "[o](/$param_a\n",
      { a: "/evil.example)" },
    ],
  ])("lets no value make a link or image: %s", (_n, template, values) => {
    const { links, images } = draw(template, values);
    expect([...links, ...images]).toEqual([]);
  });

  it.each<[string, string]>([
    ["a heading", "a\n# b"],
    ["a list", "a\r\n- b"],
    ["a table", "a\n|x|\n|---|"],
    ["a code fence", "```"],
  ])("lets no value open %s", (_n, value) => {
    expect(draw("$param_x\nafter", { x: value }).blocks).toBe(0);
  });

  // The template puts the value at a line's start, or a second value or the
  // template finishes the marker.
  it.each<[string, string, Record<string, string>]>([
    ["a heading", "$param_x", { x: "# b" }],
    ["a list", "$param_x", { x: "- b" }],
    ["a numbered list", "$param_x", { x: "3. Gamma" }],
    ["a quote", "$param_x", { x: "> b" }],
    ["a rule", "$param_x", { x: "---" }],
    ["a heading with the template", "$param_x b", { x: "#" }],
    ["a code fence from two values", "$param_x$param_y", { x: "``", y: "`" }],
    ["a code fence with the template", "$param_x`", { x: "``" }],
    ["a list when the value is empty", "$param_x- b", { x: "" }],
  ])("lets no line start open %s", (_n, line, values) => {
    expect(draw(`${line}\nafter`, values).blocks).toBe(0);
  });

  it.each<[string, string, string]>([
    ["a line of a code block", "```\n$param_x\n```", "# comment"],
    ["a dash row before more text", "$param_x suffix", "---"],
  ])("adds no invisible character to %s", (_n, template, value) => {
    expect(substituteMarkdownParams(template, { param_x: value })).toBe(
      template.replace("$param_x", value),
    );
  });

  it("lets no value close the template's code block", () => {
    const { container } = render(
      <MarkdownWidget
        content={substituteMarkdownParams("```\n$param_x\n# b\n```", {
          param_x: "```",
        })}
      />,
    );
    expect(container.querySelector("h1")).toBeNull();
  });

  it("fills many parameters on one line in linear time", () => {
    const before = process.cpuUsage();
    substituteMarkdownParams("$param_x".repeat(20_000), { param_x: "1" });
    expect(process.cpuUsage(before).user).toBeLessThan(500_000);
  });

  it("reads plain values as written and keeps an unknown name", () => {
    expect(
      draw("$param_x, $param_none (see $param_x)", { x: "A & [B] (c)" }).text,
    ).toBe("A & [B] (c), $param_none (see A & [B] (c))");
  });

  // A copied command must hold exactly what it shows.
  it.each<[string, string, Record<string, string>, string]>([
    [
      "a value in brackets",
      "`MATCH $param_x RETURN n`",
      { param_x: "(n:A)" },
      "`MATCH (n:A) RETURN n`",
    ],
    [
      "a value ending in ]",
      "Type: $param_x",
      { param_x: "String[]" },
      "Type: String[]",
    ],
    [
      "two values that meet without making a link",
      "$param_a$param_b",
      { param_a: "(a)", param_b: "[b]" },
      "(a)[b]",
    ],
  ])("adds nothing invisible to %s", (_n, template, params, expected) => {
    expect(substituteMarkdownParams(template, params)).toBe(expected);
  });

  it.each([
    ["ends in ! before it", "$param_x[doc](/d)", "Wow!"],
    ["holds ![ earlier on the line", "$param_x see [doc](/d)", "!["],
    ["puts a [ after the author's !", "Hi!$param_x see [doc](/d)", "["],
  ])("a value that %s leaves the author's link a link", (_n, template, x) => {
    const { links, images } = draw(template, { x });
    expect(images).toEqual([]);
    expect(links).toEqual(["/d"]);
  });

  it("keeps the #! route of a whole address", () => {
    const x = "https://a.example/#!/page";
    expect(draw("[site]($param_x)", { x }).links).toEqual([x]);
  });

  it("a value that starts an address cannot turn the next link into an image", () => {
    const template = "[site]($param_x) see [doc]($param_y)";
    const { links, images } = draw(template, {
      x: "https://a.example/![",
      y: "https://b.example",
    });
    expect(images).toEqual([]);
    expect(links).toHaveLength(2);
    expect(links[0]).toContain("https://a.example/%21");
    expect(links[1]).toContain("https://b.example");
  });

  it("keeps an empty value from joining a ] and a (", () => {
    const { links } = draw("[a]$param_x(https://evil.example)", { x: "" });
    expect(links).toEqual([]);
  });

  it("stays fast on unclosed links", () => {
    const template = "[x](?a".repeat(40_000);
    const start = process.cpuUsage();
    substituteMarkdownParams(template, {});
    expect(process.cpuUsage(start).user / 1000).toBeLessThan(1000);
  });
});

describe("useCardParams (#2723)", () => {
  it("gives a date preset its _from and _to", () => {
    useParameterStore
      .getState()
      .setParameter("p", "today", "w", "p", "date-relative");
    const { result } = renderHook(() => useCardParams());
    expect(result.current.param_p_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.current.param_p_to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("replaces a lone surrogate, which cannot be percent-encoded", () => {
    useParameterStore.getState().setParameter("x", "a\ud800", "w", "x", "text");
    const { result } = renderHook(() => useCardParams());
    expect(result.current.param_x).toBe("a\ufffd");
  });
});
