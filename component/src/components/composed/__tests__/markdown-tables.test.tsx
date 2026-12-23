import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { MarkdownWidget } from "../markdown-widget";

describe("MarkdownWidget — GFM tables", () => {
  it("renders a simple table", () => {
    const md = "| Name | Age |\n| --- | --- |\n| Alice | 30 |\n| Bob | 25 |";
    render(<MarkdownWidget content={md} />);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("25")).toBeInTheDocument();
  });

  it("looks like a data table: hairline rows, a quiet header, no cell boxes (#2232)", () => {
    const md = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const { container } = render(<MarkdownWidget content={md} />);
    const th = container.querySelector("th")!;
    const td = container.querySelector("td")!;
    expect(th.className).toContain("text-muted-foreground");
    expect(th.className).toContain("border-b");
    expect(td.className).toContain("border-b");
    for (const cell of [th, td]) {
      expect(cell.className).not.toMatch(/(^|\s)border(\s|$)/);
    }
  });

  it("renders header cells in <th>", () => {
    const md = "| Col1 | Col2 |\n| --- | --- |\n| a | b |";
    const { container } = render(<MarkdownWidget content={md} />);
    const ths = container.querySelectorAll("th");
    expect(ths).toHaveLength(2);
    expect(ths[0].textContent).toBe("Col1");
  });

  it("renders body cells in <td>", () => {
    const md = "| Col1 |\n| --- |\n| value |";
    const { container } = render(<MarkdownWidget content={md} />);
    const tds = container.querySelectorAll("td");
    expect(tds).toHaveLength(1);
    expect(tds[0].textContent).toBe("value");
  });

  it("escapes HTML in cell content", () => {
    const md = "| Header |\n| --- |\n| <script>alert(1)</script> |";
    const { container } = render(<MarkdownWidget content={md} />);
    const td = container.querySelector("td");
    expect(td?.innerHTML).not.toContain("<script>");
    expect(td?.textContent).toContain("<script>");
  });

  it("handles table followed by other content", () => {
    const md = "| A |\n| --- |\n| 1 |\n\nSome paragraph text.";
    render(<MarkdownWidget content={md} />);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Some paragraph text.")).toBeInTheDocument();
  });

  // ── Alignment markers ──────────────────────────────────────────────────

  it("applies text-left class for left-aligned columns (:---)", () => {
    const md = "| Left |\n| :--- |\n| val |";
    const { container } = render(<MarkdownWidget content={md} />);
    const th = container.querySelector("th");
    expect(th?.className).toContain("text-left");
    const td = container.querySelector("td");
    expect(td?.className).toContain("text-left");
  });

  it("applies text-center class for center-aligned columns (:---:)", () => {
    const md = "| Center |\n| :---: |\n| val |";
    const { container } = render(<MarkdownWidget content={md} />);
    const th = container.querySelector("th");
    expect(th?.className).toContain("text-center");
    const td = container.querySelector("td");
    expect(td?.className).toContain("text-center");
  });

  it("applies text-right class for right-aligned columns (---:)", () => {
    const md = "| Right |\n| ---: |\n| val |";
    const { container } = render(<MarkdownWidget content={md} />);
    const th = container.querySelector("th");
    expect(th?.className).toContain("text-right");
    const td = container.querySelector("td");
    expect(td?.className).toContain("text-right");
  });

  it("applies mixed alignment across columns", () => {
    const md =
      "| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |";
    const { container } = render(<MarkdownWidget content={md} />);
    const ths = container.querySelectorAll("th");
    expect(ths).toHaveLength(3);
    expect(ths[0].className).toContain("text-left");
    expect(ths[1].className).toContain("text-center");
    expect(ths[2].className).toContain("text-right");

    const tds = container.querySelectorAll("td");
    expect(tds).toHaveLength(3);
    expect(tds[0].className).toContain("text-left");
    expect(tds[1].className).toContain("text-center");
    expect(tds[2].className).toContain("text-right");
  });

  it("defaults to text-left when no alignment marker is given", () => {
    const md = "| Col |\n| --- |\n| val |";
    const { container } = render(<MarkdownWidget content={md} />);
    const th = container.querySelector("th");
    expect(th?.className).toContain("text-left");
    const td = container.querySelector("td");
    expect(td?.className).toContain("text-left");
  });

  // ── Empty cell preservation ────────────────────────────────────────────

  it("preserves empty middle cells without shifting columns", () => {
    const md = "| A | B | C |\n| --- | --- | --- |\n| a |  | c |";
    const { container } = render(<MarkdownWidget content={md} />);
    const tds = container.querySelectorAll("td");
    expect(tds).toHaveLength(3);
    expect(tds[0].textContent).toBe("a");
    expect(tds[1].textContent).toBe("");
    expect(tds[2].textContent).toBe("c");
  });

  it("preserves multiple consecutive empty cells", () => {
    const md = "| A | B | C | D |\n| --- | --- | --- | --- |\n| x |  |  | y |";
    const { container } = render(<MarkdownWidget content={md} />);
    const tds = container.querySelectorAll("td");
    expect(tds).toHaveLength(4);
    expect(tds[0].textContent).toBe("x");
    expect(tds[1].textContent).toBe("");
    expect(tds[2].textContent).toBe("");
    expect(tds[3].textContent).toBe("y");
  });

  // ── Inline markdown in cells (#2796) ───────────────────────────────────

  const cells = (md: string) => {
    const { container } = render(<MarkdownWidget content={md} />);
    return {
      container,
      th: [...container.querySelectorAll("th")],
      td: [...container.querySelectorAll("td")],
    };
  };
  const table = (cell: string) => `| ${cell} |\n| --- |\n| ${cell} |`;

  it("renders bold, a link and code in header and body cells", () => {
    const { th, td } = cells(table("**x** [l](https://example.com) `c`"));
    for (const cell of [th[0], td[0]]) {
      expect(cell.querySelector("strong")?.textContent).toBe("x");
      expect(cell.querySelector("a")?.getAttribute("href")).toBe(
        "https://example.com",
      );
      expect(cell.querySelector("code")?.textContent).toBe("c");
    }
  });

  // Cells are a security boundary: same output as a paragraph, and inert.
  it.each([
    ["raw HTML", "<script>alert(1)</script><iframe src=//e.x></iframe>"],
    ["an event handler", '<img src=x onerror="alert(1)">'],
    ["a javascript: link", "[l](javascript:alert(1))"],
    ["a data: link", "[l](data:text/html;base64,PHNjcmlwdD4=)"],
    ["a javascript: image", "![a](javascript:alert(1))"],
    ["a quote in a link address", '[l](https://e.x/"onmouseover="alert(1))'],
    ["a quote in an image address", '![a](https://e.x/"onerror="alert(1))'],
  ])("keeps %s inert in cells, as in a paragraph", (_name, attack) => {
    const paragraph = cells(attack).container.querySelector("p")!.innerHTML;
    const { container, th, td } = cells(table(attack));
    expect(th[0].innerHTML).toBe(paragraph);
    expect(td[0].innerHTML).toBe(paragraph);
    const elements = [...container.querySelectorAll("table *")];
    expect(container.querySelector("script, iframe")).toBeNull();
    for (const el of elements) {
      for (const { name, value } of el.attributes) {
        expect(name).not.toMatch(/^on/);
        expect(value).not.toMatch(/^\s*(javascript|data):/i);
      }
    }
  });

  it("keeps an escaped pipe inside its cell, in text and in code", () => {
    const { th, td } = cells(
      "| a \\| b | `c\\|d` |\n| --- | --- |\n| e \\| | `f\\|g` |",
    );
    expect(th.map((c) => c.textContent)).toEqual(["a | b", "c|d"]);
    expect(td.map((c) => c.textContent)).toEqual(["e |", "f|g"]);
    expect(td[1].querySelector("code")).not.toBeNull();
  });
});
