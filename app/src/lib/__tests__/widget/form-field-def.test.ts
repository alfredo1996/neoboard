import { afterEach, describe, it, expect, vi } from "vitest";
import {
  buildFormParams,
  cascade,
  formInitialValues,
  seedFormValues,
  formParamNames,
} from "@/lib/widget/form-field-def";
import type { FormFieldDef } from "@/lib/widget/form-field-def";

describe("buildFormParams", () => {
  it("maps a text field with a value to param_name", () => {
    const fields: FormFieldDef[] = [
      { id: "1", label: "Name", parameterName: "name", parameterType: "text" },
    ];
    const result = buildFormParams(fields, { name: "Alice" });
    expect(result).toEqual({ param_name: "Alice" });
  });

  it("omits a required text field with empty string", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: true,
      },
    ];
    const result = buildFormParams(fields, { name: "" });
    expect(result).toEqual({});
  });

  it("omits a required text field with undefined value", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: true,
      },
    ];
    const result = buildFormParams(fields, {});
    expect(result).toEqual({});
  });

  it("omits a required text field with null value", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: true,
      },
    ];
    const result = buildFormParams(fields, { name: null });
    expect(result).toEqual({});
  });

  it("splits a date-range field into param_X_from and param_X_to", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Date Range",
        parameterName: "period",
        parameterType: "date-range",
      },
    ];
    const result = buildFormParams(fields, {
      period: { from: "2024-01-01", to: "2024-12-31" },
    });
    expect(result).toEqual({
      param_period_from: "2024-01-01",
      param_period_to: "2024-12-31",
    });
  });

  it("splits a number-range field into param_X_min and param_X_max", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Rating",
        parameterName: "rating",
        parameterType: "number-range",
      },
    ];
    const result = buildFormParams(fields, { rating: [1, 5] });
    expect(result).toEqual({ param_rating_min: 1, param_rating_max: 5 });
  });

  it("includes all fields when multiple fields have values", () => {
    const fields: FormFieldDef[] = [
      { id: "1", label: "Name", parameterName: "name", parameterType: "text" },
      {
        id: "2",
        label: "Email",
        parameterName: "email",
        parameterType: "text",
      },
    ];
    const result = buildFormParams(fields, {
      name: "Alice",
      email: "alice@example.com",
    });
    expect(result).toEqual({
      param_name: "Alice",
      param_email: "alice@example.com",
    });
  });

  it("maps a multi-select field with array value", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Tags",
        parameterName: "tags",
        parameterType: "multi-select",
      },
    ];
    const result = buildFormParams(fields, { tags: ["a", "b"] });
    expect(result).toEqual({ param_tags: ["a", "b"] });
  });

  it("omits required date-range field when both from and to are missing", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Period",
        parameterName: "period",
        parameterType: "date-range",
        required: true,
      },
    ];
    const result = buildFormParams(fields, { period: {} });
    expect(result).toEqual({});
  });

  it("optional text field with empty string passes null instead of omitting", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: false,
      },
    ];
    const result = buildFormParams(fields, { name: "" });
    expect(result).toEqual({ param_name: null });
  });

  it("optional text field with undefined value passes null", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: false,
      },
    ];
    const result = buildFormParams(fields, {});
    expect(result).toEqual({ param_name: null });
  });

  it("optional date-range with empty object passes null for from and to", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Period",
        parameterName: "period",
        parameterType: "date-range",
        required: false,
      },
    ];
    const result = buildFormParams(fields, { period: {} });
    expect(result).toEqual({ param_period_from: null, param_period_to: null });
  });

  it("optional number-range with null value passes null for min and max", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Rating",
        parameterName: "rating",
        parameterType: "number-range",
        required: false,
      },
    ];
    const result = buildFormParams(fields, { rating: null });
    expect(result).toEqual({ param_rating_min: null, param_rating_max: null });
  });

  it("handles date-range with only from value", () => {
    const fields: FormFieldDef[] = [
      {
        id: "1",
        label: "Period",
        parameterName: "period",
        parameterType: "date-range",
      },
    ];
    const result = buildFormParams(fields, { period: { from: "2024-01-01" } });
    expect(result).toEqual({ param_period_from: "2024-01-01" });
  });
});

// The write route binds a saved form's submit to these names and ignores any
// other parameter (#1831), so they must be exactly the ones the form sends.
describe("formParamNames", () => {
  const fields: FormFieldDef[] = [
    {
      id: "1",
      label: "Tag",
      parameterName: "tag",
      parameterType: "text",
      required: true,
    },
    {
      id: "2",
      label: "When",
      parameterName: "when",
      parameterType: "date-range",
    },
    {
      id: "3",
      label: "Size",
      parameterName: "size",
      parameterType: "number-range",
      required: true,
    },
    {
      id: "4",
      label: "Tags",
      parameterName: "tags",
      parameterType: "multi-select",
    },
  ];

  it("names every parameter the fields can send, required or not", () => {
    expect([...formParamNames(fields)].sort()).toEqual([
      "param_size_max",
      "param_size_min",
      "param_tag",
      "param_tags",
      "param_when_from",
      "param_when_to",
    ]);
  });

  it("names every parameter buildFormParams sends for filled fields", () => {
    const sent = Object.keys(
      buildFormParams(fields, {
        tag: "t",
        when: { from: "2026-01-01", to: "2026-01-31" },
        size: [1, 9],
        tags: ["a"],
      }),
    );
    expect(sent).toHaveLength(6);
    expect(sent.filter((name) => !formParamNames(fields).has(name))).toEqual(
      [],
    );
  });

  it("names nothing for no fields", () => {
    expect(formParamNames([]).size).toBe(0);
  });
});

describe("a relative date field (#2779)", () => {
  const field: FormFieldDef = {
    id: "f",
    label: "When",
    parameterName: "when",
    parameterType: "date-relative",
  };
  afterEach(() => vi.useRealTimers());

  it("sends the preset key and the range it means on the day of the submit", () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 12) });
    expect(buildFormParams([field], { when: "yesterday" })).toEqual({
      param_when: "yesterday",
      param_when_from: "2026-03-09",
      param_when_to: "2026-03-09",
    });
  });

  it("sends all three as null when optional and empty", () => {
    expect(buildFormParams([field], {})).toEqual({
      param_when: null,
      param_when_from: null,
      param_when_to: null,
    });
  });

  it("sends nothing when required and empty", () => {
    expect(buildFormParams([{ ...field, required: true }], {})).toEqual({});
  });

  it("allows the write route to bind all three", () => {
    expect([...formParamNames([field])].sort()).toEqual([
      "param_when",
      "param_when_from",
      "param_when_to",
    ]);
  });
});

describe("formInitialValues (#2779)", () => {
  const fields: FormFieldDef[] = [
    { id: "a", label: "A", parameterName: "a", parameterType: "text" },
    {
      id: "b",
      label: "B",
      parameterName: "b",
      parameterType: "number-range",
      rangeMin: 1,
      rangeMax: 5,
    },
    { id: "c", label: "C", parameterName: "c", parameterType: "number-range" },
  ];

  it("starts a slider on its range and takes a dashboard parameter first", () => {
    expect(formInitialValues(fields, {})).toEqual({
      a: undefined,
      b: [1, 5],
      c: [0, 100],
    });
    expect(formInitialValues(fields, { a: "x", b: [2, 3] })).toEqual({
      a: "x",
      b: [2, 3],
      c: [0, 100],
    });
  });
});

describe("cascade", () => {
  const field = (parameterName: string, parentParameterName?: string) =>
    ({
      parameterName,
      parentParameterName,
      parameterType: "cascading-select",
    }) as FormFieldDef;
  const fields = [
    field("street", "town"),
    field("town", "country"),
    field("country"),
  ];

  it("empties grandchildren listed before their parents", () => {
    const before = { street: "s", town: "t", country: "IT" };

    expect(cascade(fields, before, { ...before, country: "FR" })).toEqual({
      street: undefined,
      town: undefined,
      country: "FR",
    });
  });

  const jan = { from: "2026-01-01", to: "2026-01-31" };
  const feb = { from: "2026-02-01", to: "2026-02-28" };
  it.each([
    ["a date-range parent changes", jan, feb, undefined],
    ["a date-range parent is rewritten as it was", jan, { ...jan }, "t"],
    ["a number comes back as its text", 1, "1", "t"],
  ])("treats the child right when %s", (_what, was, is, expected) => {
    const before = { country: was, town: "t" };

    expect(cascade(fields, before, { country: is, town: "t" }).town).toBe(
      expected,
    );
  });
});

describe("seedFormValues (#2779)", () => {
  const field = (
    parameterName: string,
    parentParameterName?: string,
    parameterType: FormFieldDef["parameterType"] = "cascading-select",
  ) => ({ parameterName, parentParameterName, parameterType }) as FormFieldDef;

  it.each([
    ["retyped", [field("note", undefined, "date")]],
    ["removed and added again", []],
  ])("follows the dashboard again once a field is %s", (_what, between) => {
    const fields = [field("note", undefined, "text")];
    const seed = (f: FormFieldDef[], note: string) => ({
      fields: f,
      dashboardValues: { note },
    });
    const touched = new Set(["note"]);
    const step = seedFormValues(
      { note: "typed" },
      seed(fields, "a"),
      seed(between, "a"),
      touched,
    );
    const back = between.length ? between : fields;
    const added = seedFormValues(
      step,
      seed(between, "a"),
      seed(back, "a"),
      touched,
    );

    const after = seedFormValues(
      added,
      seed(back, "a"),
      seed(back, "b"),
      touched,
    );

    expect(after.note).toBe("b");
  });

  it.each([
    ["the dashboard's own parent keeps", "IT", "Rome"],
    ["a parent the viewer picked loses", "FR", undefined],
  ])(
    "a child retyped under %s the dashboard's value",
    (_what, country, town) => {
      const dashboardValues = { country: "IT", town: "Rome" };
      const form = (type: FormFieldDef["parameterType"]) => ({
        fields: [field("country"), field("town", "country", type)],
        dashboardValues,
      });

      const next = seedFormValues(
        { country, town },
        form("select"),
        form("cascading-select"),
        new Set(["country"]),
      );

      expect(next).toEqual({ country, town });
    },
  );

  // Listed children first: each one settles after its parent.
  const chain = [field("town", "region", "select"), field("region", "country")];
  const fields = [...chain, field("country")];
  const it1 = { country: "IT", region: "IT-r", town: "IT-t" };
  const picked = { country: "FR" };

  it.each([
    [
      "the child alone moves under a picked parent",
      picked,
      { ...it1, region: "IT-r2" },
      { country: "FR", region: undefined, town: undefined },
    ],
    [
      "the whole chain moves under a picked grandparent",
      picked,
      { country: "DE", region: "DE-r", town: "DE-t" },
      { country: "FR", region: undefined, town: undefined },
    ],
    [
      "the grandchild alone moves under an emptied parent",
      picked,
      { ...it1, town: "IT-t2" },
      { country: "FR", region: undefined, town: undefined },
    ],
    [
      "the dashboard agrees with the picked parent",
      picked,
      { country: "FR", region: "FR-r", town: "FR-t" },
      { country: "FR", region: "FR-r", town: "FR-t" },
    ],
    [
      "nothing was picked",
      {},
      { country: "DE", region: "DE-r", town: "DE-t" },
      { country: "DE", region: "DE-r", town: "DE-t" },
    ],
    [
      "the viewer picked the children too",
      { country: "FR", region: "FR-r", town: "FR-t" },
      { ...it1, region: "IT-r2", town: "IT-t2" },
      { country: "FR", region: "FR-r", town: "FR-t" },
    ],
  ])("seeds a chain right when %s", (_what, pick, dashboard, expected) => {
    // The viewer picks top down, as the form's own change handler does.
    const touched = new Set<string>();
    let prev: Record<string, unknown> = it1;
    for (const [name, value] of Object.entries(pick)) {
      touched.add(name);
      prev = cascade(fields, prev, { ...prev, [name]: value }, touched);
    }

    const next = seedFormValues(
      prev,
      { fields, dashboardValues: it1 },
      { fields, dashboardValues: dashboard },
      touched,
    );

    expect(next).toEqual(expected);
  });
});

describe("seedFormValues and a slider's bounds (#2858)", () => {
  const slider = (rangeMin?: number, rangeMax?: number) =>
    [
      {
        parameterName: "r",
        parameterType: "number-range",
        rangeMin,
        rangeMax,
      },
    ] as FormFieldDef[];
  const rebound = (
    value: unknown,
    touched: string[],
    was: FormFieldDef[],
    is: FormFieldDef[],
  ) =>
    seedFormValues(
      { r: value },
      { fields: was, dashboardValues: {} },
      { fields: is, dashboardValues: {} },
      new Set(touched),
    ).r;

  it.each([
    ["max", slider(0, 5), [0, 5]],
    ["min", slider(20, 100), [20, 100]],
  ])("restarts an untouched one when its %s changes", (_what, is, expected) => {
    expect(rebound([0, 100], [], slider(0, 100), is)).toEqual(expected);
  });

  it.each([
    ["inside the new bounds", [20, 30], [20, 30]],
    ["outside them", [5, 80], [10, 50]],
    ["entirely above them", [60, 80], [50, 50]],
  ])("keeps a moved one's value %s, clamped", (_what, value, expected) => {
    expect(rebound(value, ["r"], slider(0, 100), slider(10, 50))).toEqual(
      expected,
    );
  });

  it("gives a slider that was reset the new full range", () => {
    expect(rebound(undefined, [], slider(0, 100), slider(0, 5))).toEqual([
      0, 5,
    ]);
  });

  it("changes nothing when an unset bound is written out as its default", () => {
    expect(rebound([10, 20], [], slider(), slider(0, 100))).toEqual([10, 20]);
  });
});
