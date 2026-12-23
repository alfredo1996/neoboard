import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { SingleValueChart } from "../single-value-chart";

describe("SingleValueChart", () => {
  it("renders value", () => {
    render(<SingleValueChart value={42} />);
    expect(screen.getByText("42")).toBeInTheDocument();
  });

  // #2247: the number takes the face of the card's title. WidgetCard marks the
  // panel with data-title-font; the variant below reads it.
  it("switches the number to serif when the card's titles are serif", () => {
    render(<SingleValueChart value={42} />);
    const number = screen.getByTitle("42");
    expect(number).toHaveClass("font-display");
    expect(number).toHaveClass(
      "group-data-[title-font=serif]/panel:font-serif",
    );
  });

  // #2287: the card header is the only title; a stale `title` is not drawn.
  it("renders no in-body title, even when a stale title reaches it", () => {
    render(
      <SingleValueChart
        value={42}
        {...({ title: "Users Online" } as Record<string, unknown>)}
      />,
    );
    expect(screen.queryByText("Users Online")).not.toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
  });

  // #2228: a compact figure prints its full value underneath.
  it("prints the full figure under a compact one, and only then", () => {
    const { rerender } = render(
      <SingleValueChart
        value={3250045}
        prefix="$"
        numberFormat="compact"
        decimalPlaces={1}
      />,
    );
    expect(screen.getByText("$3.3M")).toBeInTheDocument();
    expect(screen.getByText("$3,250,045")).toBeInTheDocument();
    rerender(
      <SingleValueChart value={3250045} prefix="$" numberFormat="comma" />,
    );
    expect(screen.getByText("$3,250,045")).toBeInTheDocument();
    expect(screen.getAllByText(/3,250,045/)).toHaveLength(1);
  });

  it("rounds the full figure to whole units and hides it below 1,000", () => {
    const { rerender } = render(
      <SingleValueChart
        value={3250044.58}
        prefix="$"
        numberFormat="compact"
        decimalPlaces={1}
      />,
    );
    expect(screen.getByText("$3.3M")).toBeInTheDocument();
    expect(screen.getByText("$3,250,045")).toBeInTheDocument();
    // a float tail never prints binary digits
    rerender(
      <SingleValueChart
        value={3250045.1 + 0.2}
        prefix="$"
        numberFormat="compact"
        decimalPlaces={1}
      />,
    );
    expect(screen.getByText("$3,250,045")).toBeInTheDocument();
    rerender(
      <SingleValueChart
        value={0.123}
        numberFormat="compact"
        decimalPlaces={1}
      />,
    );
    expect(screen.queryByText("0.123")).not.toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("keeps the full figure readable on a coloured fill with a colour rule too", () => {
    render(
      <SingleValueChart
        value={3250045}
        numberFormat="compact"
        stylingRules={[
          {
            id: "a",
            operator: ">",
            value: 0,
            color: "#ff0000",
            target: "color",
          },
          {
            id: "b",
            operator: ">",
            value: 0,
            color: "#00ff00",
            target: "backgroundColor",
          },
        ]}
      />,
    );
    const full = screen.getByText("3,250,045");
    expect(full).not.toHaveClass("text-muted-foreground");
    expect(full).toHaveStyle({ color: "rgb(255, 0, 0)", opacity: "0.7" });
  });

  it("renders prefix and suffix", () => {
    render(<SingleValueChart value={99} prefix="$" suffix="M" />);
    expect(screen.getByText(/\$99M/)).toBeInTheDocument();
  });

  it("formats numeric values", () => {
    const fmt = (v: number) => v.toLocaleString("en-US");
    render(<SingleValueChart value={1234567} format={fmt} />);
    expect(screen.getByText("1,234,567")).toBeInTheDocument();
  });

  it("shows up trend with the success token color", () => {
    render(
      <SingleValueChart
        value={100}
        trend={{ direction: "up", label: "+12%" }}
      />,
    );
    const trend = screen.getByText(/\+12%/);
    expect(trend).toBeInTheDocument();
    // Token-based, not a raw Tailwind green — so it tracks the theme (#1059).
    expect(trend).toHaveClass("text-[hsl(var(--success))]");
  });

  it("shows down trend with the danger token color", () => {
    render(
      <SingleValueChart
        value={80}
        trend={{ direction: "down", label: "-5%" }}
      />,
    );
    const trend = screen.getByText(/-5%/);
    expect(trend).toBeInTheDocument();
    expect(trend).toHaveClass("text-[hsl(var(--destructive))]");
  });

  it("shows loading state", () => {
    const { container } = render(<SingleValueChart value={0} loading />);
    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();
  });

  it("shows error state", () => {
    render(<SingleValueChart value={0} error={new Error("No data")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("No data");
  });

  it("does not format the value while it shows an error (#2792)", () => {
    const format = (v: number) => new Date(v).toISOString();
    render(
      <SingleValueChart
        value={Number.NaN}
        format={format}
        error={new Error("No data")}
      />,
    );
    expect(screen.getByText("No data")).toBeInTheDocument();
  });

  it("error state is the shared card with no icon (#2704)", () => {
    render(<SingleValueChart value={0} error={new Error("boom")} />);
    expect(screen.getByRole("alert").querySelector("svg")).toBeNull();
  });

  it("applies custom className", () => {
    render(<SingleValueChart value={42} className="custom" />);
    expect(screen.getByTestId("single-value-chart")).toHaveClass("custom");
  });

  it("sits straight on the widget's panel, in no box of its own (#2219)", () => {
    render(<SingleValueChart value={42} />);
    expect(screen.getByTestId("single-value-chart").className).not.toMatch(
      /\b(border|rounded|shadow|bg-card)/,
    );
  });

  it("fills the content area, with padding, when a background rule applies", () => {
    render(
      <SingleValueChart
        value={50}
        stylingRules={[
          {
            id: "r1",
            operator: ">",
            value: 10,
            color: "#3b82f6",
            target: "backgroundColor",
          },
        ]}
      />,
    );
    const root = screen.getByTestId("single-value-chart");
    expect(root).toHaveClass("h-full", "rounded-sm", "p-4");
  });

  it("adds no padding box when no background rule applies", () => {
    render(<SingleValueChart value={50} />);
    expect(screen.getByTestId("single-value-chart")).not.toHaveClass("p-4");
  });

  // --- New options: fontSize ---

  it("applies text-xl class for fontSize sm", () => {
    const { container } = render(<SingleValueChart value={42} fontSize="sm" />);
    const valueEl = container.querySelector(".text-xl");
    expect(valueEl).toBeInTheDocument();
  });

  it("sets the default figure at the text-kpi step, not an arbitrary 34px (#2228, #2336)", () => {
    const { container } = render(<SingleValueChart value={42} />);
    const valueEl = container.querySelector(".text-kpi");
    expect(container.querySelector(".text-\\[34px\\]")).toBeNull();
    expect(valueEl).toBeInTheDocument();
  });

  it("applies text-5xl class for fontSize xl", () => {
    const { container } = render(<SingleValueChart value={42} fontSize="xl" />);
    const valueEl = container.querySelector(".text-5xl");
    expect(valueEl).toBeInTheDocument();
  });

  // --- New options: numberFormat ---

  it("formats number with comma when numberFormat is comma", () => {
    render(<SingleValueChart value={1234567} numberFormat="comma" />);
    expect(screen.getByText("1,234,567")).toBeInTheDocument();
  });

  it("formats number as compact when numberFormat is compact", () => {
    render(<SingleValueChart value={1500000} numberFormat="compact" />);
    // Intl compact format for 1.5M
    expect(screen.getByText(/1\.5M/i)).toBeInTheDocument();
  });

  // #1396 — percent takes a ratio and scales it, so the KPI showing
  // "401 / 2000" now reads 20.05% rather than 0.2%.
  it("scales a ratio when numberFormat is percent", () => {
    render(<SingleValueChart value={0.75} numberFormat="percent" />);
    expect(screen.getByText("75%")).toBeInTheDocument();
  });

  it("uses plain display when numberFormat is plain (default)", () => {
    render(<SingleValueChart value={1234} />);
    expect(screen.getByText("1234")).toBeInTheDocument();
  });

  it("format prop takes precedence over numberFormat", () => {
    render(
      <SingleValueChart
        value={1000}
        format={(v) => `~${v}`}
        numberFormat="comma"
      />,
    );
    expect(screen.getByText("~1000")).toBeInTheDocument();
  });

  // --- Styling rules (replaced legacy colorThresholds) ---

  it("applies styling rule color when value matches", () => {
    const rules = [
      { id: "r1", operator: "<" as const, value: 50, color: "#ff0000" },
      { id: "r2", operator: ">=" as const, value: 50, color: "#00ff00" },
    ];
    const { container } = render(
      <SingleValueChart value={30} stylingRules={rules} />,
    );
    const valueEl = container.querySelector("[style]");
    expect(valueEl).toHaveStyle({ color: "rgb(255, 0, 0)" });
  });

  it("applies second styling rule when value exceeds first threshold", () => {
    const rules = [
      { id: "r1", operator: "<" as const, value: 50, color: "#ff0000" },
      { id: "r2", operator: ">=" as const, value: 50, color: "#00ff00" },
    ];
    const { container } = render(
      <SingleValueChart value={75} stylingRules={rules} />,
    );
    const valueEl = container.querySelector("[style]");
    expect(valueEl).toHaveStyle({ color: "rgb(0, 255, 0)" });
  });

  it("does not apply styling rule color for string values", () => {
    const rules = [
      { id: "r1", operator: "<" as const, value: 50, color: "red" },
    ];
    render(<SingleValueChart value="N/A" stylingRules={rules} />);
    expect(screen.getByTitle("N/A").style.color).toBe("");
  });

  // --- decimalPlaces ---

  it("formats value with decimalPlaces", () => {
    render(<SingleValueChart value={3.14159} decimalPlaces={2} />);
    expect(screen.getByText("3.14")).toBeInTheDocument();
  });

  it("pads with zeros when decimalPlaces exceeds precision", () => {
    render(<SingleValueChart value={5} decimalPlaces={2} />);
    expect(screen.getByText("5.00")).toBeInTheDocument();
  });

  it("combines decimalPlaces with numberFormat comma", () => {
    render(
      <SingleValueChart
        value={1234567.891}
        decimalPlaces={1}
        numberFormat="comma"
      />,
    );
    expect(screen.getByText("1,234,567.9")).toBeInTheDocument();
  });

  it("ignores decimalPlaces of -1 (automatic)", () => {
    render(<SingleValueChart value={3.14159} decimalPlaces={-1} />);
    expect(screen.getByText("3.14159")).toBeInTheDocument();
  });

  // #1671 — a null metric is no data: not 0, and not dressed as "$0M".
  it("renders a null value as a dash without prefix or suffix", () => {
    const { container } = render(
      <SingleValueChart value={null} prefix="$" suffix="M" />,
    );
    expect(screen.getByText("\u2014")).toBeInTheDocument();
    expect(screen.getByText("No value")).toHaveClass("sr-only");
    expect(container).not.toHaveTextContent("0");
    expect(container).not.toHaveTextContent("$");
    expect(container).not.toHaveTextContent("M");
  });
});

// #2792: jsdom has no layout, so the figure's box and content widths are
// stubbed; the content scales with the font, as text does.
describe("SingleValueChart in a narrow card", () => {
  function layout(box: number, textAt34: number, hinting = 0) {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(box);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        const px = Number.parseFloat(this.style.fontSize) || 34;
        return Math.ceil((textAt34 * px) / 34 + (px < 34 ? hinting : 0));
      },
    );
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "34px",
    } as CSSStyleDeclaration);
  }
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [177, 205, "29px"],
    [300, 205, ""],
    [40, 205, "14px"],
  ])("in %ipx a %ipx figure is set at '%s'", (box, text, fontSize) => {
    layout(box, text);
    render(<SingleValueChart value={1234567} prefix="$" />);
    const figure = screen.getByTitle("$1234567");
    expect(figure.style.fontSize).toBe(fontSize);
    // Whatever still does not fit ends in an ellipsis, never a cut digit.
    expect(figure).toHaveClass("overflow-hidden", "text-ellipsis");
    expect(screen.getByText("$1234567")).toHaveClass("whitespace-nowrap");
  });

  // A worded prefix or suffix wraps at its own spaces; what is attached to the
  // number without one does not come apart from it.
  it.each([
    ["", " orders", "1234"],
    ["about $", "% off", "$1234%"],
    ["US $ ", "/day each", "1234/day"],
  ])("keeps only the number of '%s…%s' on one line", (prefix, suffix, word) => {
    render(<SingleValueChart value={1234} prefix={prefix} suffix={suffix} />);
    const figure = screen.getByTitle(`${prefix}1234${suffix}`.trim());
    expect(figure).not.toHaveClass("whitespace-nowrap");
    expect(figure.textContent).toBe(`${prefix}1234${suffix}`);
    const number = figure.querySelector(".whitespace-nowrap");
    expect(number?.textContent).toBe(word);
  });

  // Linux rounds each glyph's width per size, so text set at half the size is
  // a little wider than half: one proportional step left 5px sticking out.
  it("keeps shrinking while the smaller text is wider than its share", () => {
    layout(177, 205, 5);
    render(<SingleValueChart value="1234567" />);
    expect(screen.getByTitle("1234567").style.fontSize).toBe("28px");
  });

  it("leaves room for descenders in the clipped figure", () => {
    render(<SingleValueChart value={95} suffix=" kg/day" />);
    expect(screen.getByTitle("95 kg/day")).toHaveClass(
      "py-[0.15em]",
      "-my-[0.15em]",
    );
  });

  it("fits the figure again once an error clears", () => {
    layout(177, 205);
    const { rerender } = render(
      <SingleValueChart value="1234567" error={new Error("boom")} />,
    );
    rerender(<SingleValueChart value="1234567" />);
    expect(screen.getByTitle("1234567").style.fontSize).toBe("29px");
  });

  it("lets a text value wrap at its own size", () => {
    // Wrapped text is as wide as its box, not as its one-line length.
    layout(177, 177);
    const text = "Delivery delayed in the northern region";
    render(<SingleValueChart value={text} />);
    const figure = screen.getByTitle(text);
    expect(figure).not.toHaveClass("whitespace-nowrap");
    expect(figure.style.fontSize).toBe("");
  });

  // Which strings may wrap is not guessed from their script or letters: the
  // size is what keeps one on a line, when one line is all the card holds.
  it.each([
    "配送が北部地域で遅れているため対応が必要です",
    "12億3456万7890円",
    "1 234 567 890 USD",
    "23 December 2026",
    "1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144",
  ])("lets '%s' wrap", (text) => {
    render(<SingleValueChart value={text} />);
    expect(screen.getByTitle(text)).not.toHaveClass("whitespace-nowrap");
  });

  // A card `height` px high: a line is 1.2 times the font, `textAt34` px of
  // text wraps at the box, and `below` px of other lines follow the figure.
  function card(
    box: number,
    textAt34: number,
    height: number,
    below = 0,
    filled = height,
    // The figure's bottom padding, in em.
    padding = 0,
  ) {
    layout(box, textAt34);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(box);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el) =>
        ({
          fontSize: "34px",
          paddingBottom: `${padding * (Number.parseFloat((el as HTMLElement).style.fontSize) || 34)}px`,
          overflowY: (el as HTMLElement).dataset.card ? "hidden" : "visible",
        }) as CSSStyleDeclaration,
    );
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const el = this as HTMLElement;
        if (el.dataset.card) return { bottom: height } as DOMRect;
        if (el.dataset.filled) return { bottom: filled } as DOMRect;
        const figure = el.title ? el : (el.firstElementChild as HTMLElement);
        const px = Number.parseFloat(figure.style.fontSize) || 34;
        const lines = Math.ceil((textAt34 * px) / 34 / box);
        const leading = Number(figure.style.lineHeight) || 1.2;
        const bottom = lines * px * leading + (el.title ? padding * px : below);
        return { bottom } as DOMRect;
      },
    );
  }

  const inCard = (element: React.ReactElement) =>
    render(<div data-card="true">{element}</div>);

  it.each([
    ["a roomy card keeps the full size", 200, "", 0],
    ["a one-row card takes the first size that fits", 49, "22px", 0],
    ["the lines below share the height", 80, "27px", 20],
    // Nothing the figure does makes room for them.
    ["lines that never fit leave the figure its own room", 80, "34px", 200],
    ["a card that fits no size stops at the floor", 10, "14px", 0],
  ])("%s", (_, height, fontSize, below) => {
    card(177, 300, height, below);
    inCard(<SingleValueChart value="23 December 2026" />);
    const figure = screen.getByTitle("23 December 2026");
    expect(figure.style.fontSize).toBe(fontSize);
  });

  // A unit wrapped below the card's edge would vanish with no mark, and
  // "1,234,567 thousand euros" would read as 1,234,567: one line gets an "…".
  it("keeps a number's unit on its line when no size fits, and only then", () => {
    card(177, 900, 20);
    const { rerender } = inCard(
      <SingleValueChart value={1234567} suffix=" thousand euros" />,
    );
    const figure = screen.getByTitle("1234567 thousand euros");
    expect(figure.style.whiteSpace).toBe("nowrap");

    vi.restoreAllMocks();
    card(177, 900, 400);
    rerender(
      <div data-card="true">
        <SingleValueChart value={1234567} suffix=" thousand euros" />
      </div>,
    );
    expect(figure.style.whiteSpace).toBe("");
  });

  it("still wraps a text no size fits: more of it shows", () => {
    card(177, 900, 20);
    inCard(<SingleValueChart value="a long sentence" />);
    expect(screen.getByTitle("a long sentence").style.whiteSpace).toBe("");
  });

  // A class's line height is fixed (text-2xl), so a smaller font alone frees
  // no room: the fitted figure's lines must scale with it.
  it("tightens a shrunk figure's line, and only a shrunk one", () => {
    card(177, 100, 38);
    inCard(<SingleValueChart value="42" />);
    const figure = screen.getByTitle("42");
    expect([figure.style.fontSize, figure.style.lineHeight]).toEqual([
      "34px",
      "1.1",
    ]);
    vi.restoreAllMocks();
    card(177, 100, 200);
    inCard(<SingleValueChart value="43" />);
    expect(screen.getByTitle("43").style.lineHeight).toBe("");
  });

  // text-5xl's line is 1: a shrunk figure must not get a taller one.
  it("never loosens the line of a class that sets it tight", () => {
    card(177, 100, 30);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el) =>
        ({
          fontSize: "34px",
          lineHeight: "34px",
          overflowY: (el as HTMLElement).dataset.card ? "hidden" : "visible",
        }) as CSSStyleDeclaration,
    );
    inCard(<SingleValueChart value="42" />);
    const figure = screen.getByTitle("42");
    expect([figure.style.fontSize, figure.style.lineHeight]).toEqual([
      "30px",
      "1",
    ]);
  });

  // The padding holds descenders inside the clip: it is not text to keep on
  // the card.
  it("does not shrink a figure for its own bottom padding", () => {
    card(177, 100, 40, 200, 40, 0.15);
    inCard(<SingleValueChart value="42" />);
    expect(screen.getByTitle("42").style.fontSize).toBe("34px");
  });

  it("keeps the figure on its coloured fill", () => {
    card(177, 150, 100, 0, 30);
    inCard(
      <SingleValueChart
        value={42}
        stylingRules={[
          {
            id: "1",
            operator: ">",
            value: 0,
            color: "#000000",
            target: "backgroundColor",
          },
        ]}
      />,
    );
    expect(screen.getByTitle("42").style.fontSize).toBe("27px");
  });

  // scrollWidth is whole pixels: a word 0.4px too wide reads as fitting, and
  // the browser still ends it in an ellipsis.
  it("shrinks a figure that is a fraction of a pixel too wide", () => {
    layout(177, 177);
    const room = (el: HTMLElement) => (el.style.marginRight ? 176 : 177);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return room(this);
      },
    );
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        const px = Number.parseFloat(this.style.fontSize) || 34;
        return Math.max(room(this), Math.round((177.4 * px) / 34));
      },
    );
    render(<SingleValueChart value="1234567890.12" />);
    const figure = screen.getByTitle("1234567890.12");
    expect(figure.style.fontSize).toBe("33px");
    expect(figure.style.marginRight).toBe("");
  });

  // A web font that arrives late is wider than the fallback it replaces.
  it("refits once the fonts are ready", async () => {
    const ready = Promise.resolve();
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { status: "loading", ready },
    });
    try {
      layout(300, 205);
      render(<SingleValueChart value="1234567" />);
      const figure = screen.getByTitle("1234567");
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        177,
      );
      expect(figure.style.fontSize).toBe("");
      await ready;
      expect(figure.style.fontSize).toBe("29px");
    } finally {
      Reflect.deleteProperty(document, "fonts");
    }
  });

  // One observer for the figure's life and no wait for fonts that are in: a
  // dashboard of KPIs re-renders often, and every fit forces a layout.
  it("observes once and waits for no loaded font on a re-render", () => {
    let observers = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor() {
          observers += 1;
        }
        observe() {}
        disconnect() {}
      },
    );
    const ready = vi.fn();
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        status: "loaded",
        get ready() {
          ready();
          return Promise.resolve();
        },
      },
    });
    try {
      const { rerender } = render(<SingleValueChart value={1} />);
      rerender(<SingleValueChart value={2} />);
      rerender(<SingleValueChart value={3} />);
      expect(observers).toBe(1);
      expect(ready).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, "fonts");
      vi.unstubAllGlobals();
    }
  });

  // A number the query formatted itself: it may wrap before its unit, but the
  // digits are one word, so a box narrower than them cut the number short.
  it.each([
    ["1234567890.12 USD", 177, "24px"],
    ["1234567890.12 USD", 40, "14px"],
  ])(
    "never cuts the number in '%s' at %ipx without a mark",
    (text, box, px) => {
      layout(box, 244);
      render(<SingleValueChart value={text} />);
      const figure = screen.getByTitle(text);
      expect(figure.style.fontSize).toBe(px);
      expect(figure).toHaveClass("overflow-hidden", "text-ellipsis");
    },
  );

  // Resizing the observed element inside its own observer callback raises
  // "ResizeObserver loop completed with undelivered notifications".
  it("refits a frame after a resize, not inside the observer callback", () => {
    const observed: Element[] = [];
    let notify = () => {};
    let frame = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      frame = callback;
      return 1;
    });
    layout(300, 205);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el) =>
        ({
          fontSize: "34px",
          overflowY: (el as HTMLElement).dataset.card ? "hidden" : "visible",
        }) as CSSStyleDeclaration,
    );
    const { container } = render(
      <div data-card="true">
        <SingleValueChart value="1234567" />
      </div>,
    );
    const figure = screen.getByTitle("1234567");
    // The card too: its height can change while the figure's box does not.
    expect(observed).toEqual([figure, container.firstElementChild]);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(177);
    notify();
    expect(figure.style.fontSize).toBe("");
    frame();
    expect(figure.style.fontSize).toBe("29px");
    vi.unstubAllGlobals();
  });
});
