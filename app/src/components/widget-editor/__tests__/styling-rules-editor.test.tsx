import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { Dialog, DialogContent } from "@neoboard/components";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import type { StylingRule } from "@/lib/db/schema";
import { StylingRulesEditor } from "../styling-rules-editor";

const FIELDS = [
  {
    field: "Compare Against",
    operator: "<=",
    key: "value",
    ref: "parameterRef",
  },
  {
    field: "From (min)",
    operator: "between",
    key: "value",
    ref: "parameterRef",
  },
  {
    field: "To (max)",
    operator: "between",
    key: "valueTo",
    ref: "parameterRefTo",
  },
] as const;

const rule = () => useWidgetEditorStore.getState().stylingRules[0];

async function typeOver(field: string, text: string) {
  const user = userEvent.setup();
  const input = screen.getByRole("combobox", { name: field });
  await user.clear(input);
  await user.type(input, text);
  return input;
}

function open(
  overrides: Partial<StylingRule> & Pick<StylingRule, "operator">,
  parameterSuggestions = ["region"],
) {
  useWidgetEditorStore.setState({
    chartType: "single-value",
    parameterSuggestions,
    stylingRules: [{ id: "r1", value: 0, color: "#3b82f6", ...overrides }],
  });
  render(
    <Dialog open>
      <DialogContent>
        <StylingRulesEditor onBack={() => {}} />
      </DialogContent>
    </Dialog>,
  );
}

describe.each(FIELDS)("$field with parameters (#2794)", (f) => {
  beforeEach(() => useWidgetEditorStore.setState({ stylingRules: [] }));

  it.each([
    ["-5", -5],
    ["1e3", "1e3"],
    ["1.50", "1.50"],
    ["regio", "regio"],
    ["-", "-"],
    ["Infinity", "Infinity"],
  ])("keeps %s as typed", async (typed, stored) => {
    open({ operator: f.operator });
    const input = await typeOver(f.field, typed);
    expect(input).toHaveValue(typed);
    expect(rule()[f.key]).toBe(stored);
  });

  it("picks a parameter typed letter by letter, then drops it for a number", async () => {
    open({ operator: f.operator });
    await typeOver(f.field, "region");
    expect(rule()[f.ref]).toBe("region");

    await typeOver(f.field, "7");
    expect(rule()[f.ref]).toBeUndefined();
    expect(rule()[f.key]).toBe(7);
  });
});

// A dashboard without parameters renders a plain number input instead.
describe("Compare Against without parameters (#2794)", () => {
  it.each([
    ["-5", -5],
    ["", ""],
  ])("keeps '%s' as typed", async (typed, stored) => {
    open({ operator: "<=", value: 7 }, []);
    const user = userEvent.setup();
    const input = screen.getByRole("spinbutton", { name: "Compare Against" });
    await user.clear(input);
    if (typed) await user.type(input, typed);
    expect(input).toHaveDisplayValue(typed);
    expect(rule().value).toBe(stored);
  });
});
