/**
 * ParamSelect — the wrapper's own contract, rendered.
 *
 * Two things live here and nowhere else (#1629):
 *  1. READ coercion — `String(currentEntry.value ?? "")`. The store holds the
 *     DB's typed value (a number 42); ParamSelector matches its `value` prop
 *     against option `value` STRINGS. Drop the String() and a set parameter
 *     silently renders as the placeholder.
 *  2. WRITE mapping — empty selection clears the parameter, otherwise the
 *     chosen string is mapped back through `seed.options` to `rawValue` using
 *     `!== undefined` (not `??`, not truthiness) so 0 / "" / false / null
 *     survive as DB types.
 * Plus the `onSearch={searchable ? … : undefined}` gate.
 *
 * These assert what the COMPONENT does — delete param-select.tsx and this file
 * fails to import.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import type { ParamActions } from "../use-param-actions";
import type { ParameterType } from "@/stores/parameter-store";
import type { SeedQueryResult } from "../use-seed-query-options";

/* ---------- mocks (declared before imports) ---------- */

const paramSelectorProps: Array<Record<string, unknown>> = [];

vi.mock("@neoboard/components", () => ({
  Button: ({
    children,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...rest}>{children}</button>
  ),
  ParamSelector: (p: Record<string, unknown>) => {
    paramSelectorProps.push(p);
    return (
      <div data-testid={`param-selector-${p.parameterName}`}>
        <button
          data-testid="ps-change"
          onClick={() => (p.onChange as (v: string) => void)("42")}
        >
          choose 42
        </button>
        <button
          data-testid="ps-change-missing"
          onClick={() => (p.onChange as (v: string) => void)("not-an-option")}
        >
          choose missing
        </button>
        <button
          data-testid="ps-clear"
          onClick={() => (p.onChange as (v: string) => void)("")}
        >
          clear
        </button>
      </div>
    );
  },
}));

/* ---------- import under test ---------- */
import { ParamSelect } from "../param-select";
import { ParameterSourceMapContext } from "../parameter-source-map-context";
import { ConnectorUnavailableError } from "@/lib/api/api-client";
import { hintForConnectionErrorCode } from "@/lib/connector/connection-error-classifier";

type Entry = ParamActions["currentEntry"];

let actions: ParamActions;
let setSearchTerm: ReturnType<typeof vi.fn<(term: string) => void>>;

function makeActions(currentEntry?: Entry): ParamActions {
  return {
    set: vi.fn<(value: unknown) => void>(),
    clear: vi.fn<() => void>(),
    setCompanion:
      vi.fn<(suffix: string, value: unknown, type: ParameterType) => void>(),
    clearCompanion: vi.fn<(suffix: string) => void>(),
    retype: vi.fn<(value: unknown) => void>(),
    setLabel: vi.fn<(label: string) => void>(),
    currentEntry,
  };
}

function entry(value: unknown): Entry {
  return {
    value,
    source: "Parameter Selector",
    field: "choice",
    type: "select",
    sourceType: "selector-widget",
  };
}

function makeSeed(over: Partial<SeedQueryResult> = {}): SeedQueryResult {
  return {
    options: [{ value: "42", label: "Forty-Two", rawValue: 42 }],
    loading: false,
    fetching: false,
    error: null,
    refetch: vi.fn(),
    setSearchTerm,
    parentValue: undefined,
    serverFiltered: false,
    ...over,
  };
}

function renderSelect(
  over: {
    currentEntry?: Entry;
    seed?: Partial<SeedQueryResult>;
    searchable?: boolean;
    parentParameterName?: string;
    placeholder?: string;
    className?: string;
  } = {},
) {
  actions = makeActions(over.currentEntry);
  render(
    <ParamSelect
      parameterName="choice"
      actions={actions}
      seed={makeSeed(over.seed)}
      searchable={over.searchable ?? false}
      parentParameterName={over.parentParameterName}
      placeholder={over.placeholder}
      className={over.className}
    />,
  );
  return paramSelectorProps[paramSelectorProps.length - 1];
}

beforeEach(() => {
  vi.clearAllMocks();
  paramSelectorProps.length = 0;
  // clearAllMocks clears calls, not implementations — rebuild the spies.
  setSearchTerm = vi.fn<(term: string) => void>();
  actions = makeActions();
});

describe("ParamSelect — read coercion", () => {
  it("passes '' when there is no stored entry (placeholder, not undefined)", () => {
    const props = renderSelect();
    expect(props.value).toBe("");
  });

  it("stringifies a typed value so the option matches by string", () => {
    const props = renderSelect({ currentEntry: entry(42) });
    expect(props.value).toBe("42");
  });

  it("maps a null stored value to '' rather than the literal 'null'", () => {
    const props = renderSelect({ currentEntry: entry(null) });
    expect(props.value).toBe("");
  });

  it("stringifies a boolean stored value", () => {
    const props = renderSelect({ currentEntry: entry(false) });
    expect(props.value).toBe("false");
  });
});

describe("ParamSelect — write mapping", () => {
  it("sets the option's rawValue as a NUMBER, not the option string", () => {
    renderSelect();
    fireEvent.click(screen.getByTestId("ps-change"));
    expect(actions.set).toHaveBeenCalledTimes(1);
    // The chosen option's label rides along so the filter chip can show it (#2334).
    expect(actions.set).toHaveBeenCalledWith(42, "Forty-Two");
    expect(actions.clear).not.toHaveBeenCalled();
  });

  it.each([
    ["zero", 0],
    ["empty string", ""],
    ["false", false],
    ["null", null],
  ] as const)(
    "keeps a falsy rawValue (%s) instead of the string",
    (_l, raw) => {
      renderSelect({
        seed: { options: [{ value: "42", label: "F", rawValue: raw }] },
      });
      fireEvent.click(screen.getByTestId("ps-change"));
      expect(actions.set).toHaveBeenCalledWith(raw, "F");
    },
  );

  it("falls back to the raw string when the option has no rawValue", () => {
    renderSelect({ seed: { options: [{ value: "42", label: "F" }] } });
    fireEvent.click(screen.getByTestId("ps-change"));
    expect(actions.set).toHaveBeenCalledWith("42", "F");
  });

  it("falls back to the raw string when the value is not in the option list", () => {
    renderSelect();
    fireEvent.click(screen.getByTestId("ps-change-missing"));
    expect(actions.set).toHaveBeenCalledWith("not-an-option", undefined);
  });

  it("clears the parameter on an empty selection instead of setting ''", () => {
    renderSelect({ currentEntry: entry(42) });
    fireEvent.click(screen.getByTestId("ps-clear"));
    expect(actions.clear).toHaveBeenCalledTimes(1);
    expect(actions.set).not.toHaveBeenCalled();
  });
});

/**
 * #1678 — a seed query that rejects used to render as an empty dropdown:
 * no message, no way to tell a dead connector from "no rows", and every
 * widget gated on this parameter stuck on "Waiting for parameters…".
 */
// A default or an unmarked link is text; the store must hold what picking the option would (#2097).
describe("ParamSelect — a restored string takes its option's type", () => {
  // `retype`, not `set`: a value restored from a link stays "Set by URL" (#2114).
  it("rewrites a stored '42' as the option's rawValue 42", () => {
    renderSelect({ currentEntry: entry("42") });
    expect(actions.retype).toHaveBeenCalledExactlyOnceWith(42);
    expect(actions.set).not.toHaveBeenCalled();
  });

  it.each([
    ["an already typed value", entry(42), undefined],
    ["options still loading", entry("42"), { options: [] }],
    [
      "a string option",
      entry("42"),
      { options: [{ value: "42", label: "F" }] },
    ],
    // Only the loaded options can type a text value; a marked link needs none (#2124).
    [
      "a server-filtered page that lacks the value",
      entry("1234"),
      {
        serverFiltered: true,
        options: [{ value: "1", label: "Ann", rawValue: 1 }],
      },
    ],
  ])("leaves the store alone with %s", (_l, currentEntry, seed) => {
    renderSelect({ currentEntry, seed });
    expect(actions.retype).not.toHaveBeenCalled();
    expect(actions.set).not.toHaveBeenCalled();
  });
});

describe("ParamSelect — seed query error (#1678)", () => {
  it("names the connector and shows the classifier hint instead of an empty list", () => {
    renderSelect({
      seed: {
        options: [],
        error: new ConnectorUnavailableError("timeout exceeded", "network"),
      },
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Connector unavailable");
    expect(alert).toHaveTextContent(hintForConnectionErrorCode("network"));
    // No dropdown at all — the failure is not "no options".
    expect(screen.queryByTestId("param-selector-choice")).toBeNull();
  });

  it("shows the message of any other seed query failure", () => {
    renderSelect({
      seed: { options: [], error: new Error("relation x does not exist") },
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("relation x does not exist");
    expect(alert).not.toHaveTextContent("Connector unavailable");
  });

  // The seed query has no interval and no auto-retry, and nothing else on the
  // dashboard invalidates it: without this button the select — and everything
  // gated on it — stays dead until a reload, which the issue rules out.
  it("offers a Retry that re-runs the seed query", () => {
    const refetch = vi.fn();
    renderSelect({
      seed: {
        options: [],
        error: new ConnectorUnavailableError("timeout exceeded", "network"),
        refetch,
      },
    });
    screen.getByRole("button", { name: "Retry" }).click();
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe("ParamSelect — prop forwarding", () => {
  it.each([true, false])(
    "forwards seed.serverFiltered=%s (#1411)",
    (serverFiltered) => {
      const props = renderSelect({
        searchable: true,
        seed: { serverFiltered },
      });
      expect(props.serverFiltered).toBe(serverFiltered);
    },
  );

  it("withholds onSearch when the select is not searchable", () => {
    const props = renderSelect({ searchable: false });
    expect(props.searchable).toBe(false);
    expect(props.onSearch).toBeUndefined();
  });

  it("wires onSearch to seed.setSearchTerm when searchable", () => {
    const props = renderSelect({ searchable: true });
    expect(props.searchable).toBe(true);
    (props.onSearch as (t: string) => void)("ber");
    expect(setSearchTerm).toHaveBeenCalledWith("ber");
  });

  it("forwards options, loading, parentValue and parentParameterName", () => {
    const props = renderSelect({
      seed: { loading: true, parentValue: "US" },
      parentParameterName: "country",
    });
    expect(props.loading).toBe(true);
    expect(props.parentValue).toBe("US");
    expect(props.parentParameterName).toBe("country");
    expect(props.options).toEqual([
      { value: "42", label: "Forty-Two", rawValue: 42 },
    ]);
  });

  it("names no parent to wait for when the parent is optional and empty", () => {
    const props = renderSelect({
      seed: { parentOptionalEmpty: true },
      parentParameterName: "country",
    });
    expect(props.parentParameterName).toBeUndefined();
  });

  it("forwards parameterName, placeholder and className", () => {
    const props = renderSelect({ placeholder: "Pick one", className: "w-40" });
    expect(props.parameterName).toBe("choice");
    expect(props.placeholder).toBe("Pick one");
    expect(props.className).toBe("w-40");
    expect(screen.getByTestId("param-selector-choice")).toBeInTheDocument();
  });
});

describe("ParamSelect — waiting for a grandparent (#2682)", () => {
  const seed = makeSeed({ waitingFor: "year" });
  const renderWaiting = (
    sourceMap?: React.ComponentProps<
      typeof ParameterSourceMapContext.Provider
    >["value"],
  ) => {
    render(
      <ParameterSourceMapContext.Provider value={sourceMap}>
        <ParamSelect
          parameterName="choice"
          actions={makeActions()}
          seed={seed}
          searchable={false}
          parentParameterName="continent"
        />
      </ParameterSourceMapContext.Provider>,
    );
    return paramSelectorProps[paramSelectorProps.length - 1];
  };

  it("hands down what it waits for, as words, and drops the parent's value", () => {
    const props = renderWaiting();
    expect(props.waitingFor).toBe("Year");
    expect(props.parentParameterName).toBe("year");
    expect(props.parentValue).toBeUndefined();
  });

  it("names it by its selector's title when the page has one", () => {
    const props = renderWaiting({
      year: [
        { widgetId: "w", widgetTitle: "Fiscal year", label: "Fiscal year" },
      ],
    } as never);
    expect(props.waitingFor).toBe("Fiscal year");
  });
});
