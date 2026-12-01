import { describe, it, expect } from "vitest";
import {
  formatNumber,
  formatDate,
  buildTimeAxisLabelFormatter,
  buildTooltipFormatter,
  buildPercentTooltipFormatter,
  formatOneDecimal,
} from "../chart-utils";
import { formatAxisCompact } from "../theme";
import { resolveLocale } from "../../lib/format-locale";
import { canonicalLocale } from "../../lib/locale-tag";

/**
 * A dashboard's locale (#2483). No locale is today's behaviour, byte for byte:
 * the first table pins it with literals captured before the change. The
 * locale cases compare against `Intl` itself, never a literal, because ICU
 * versions differ in how they write Italian compact figures.
 */

const NO_LOCALE: [string, number | string, object, string][] = [
  ["default", 12345.6, {}, "12,345.60"],
  [
    "comma 1dp",
    12345.6,
    { numberFormat: "comma", decimalPlaces: 1 },
    "12,345.6",
  ],
  ["plain", 1234.5, { numberFormat: "plain" }, "1234.5"],
  ["percent", 0.2005, { numberFormat: "percent" }, "20.05%"],
  [
    "percent 1dp",
    0.2005,
    { numberFormat: "percent", decimalPlaces: 1 },
    "20.1%",
  ],
  ["compact", 1200000, { numberFormat: "compact" }, "1.2M"],
  ["compact 45200", 45200, { numberFormat: "compact" }, "45K"],
  ["axis", 1200000, { context: "axis" }, "1.2M"],
  ["axis 8000", 8000, { context: "axis" }, "8K"],
  ["label", 1234567, { context: "label" }, "1.23M"],
  ["tooltip", 879282.724, { context: "tooltip" }, "879,282.72"],
  [
    "20 digits",
    "12345678901234567890.5",
    { numberFormat: "comma" },
    "12,345,678,901,234,567,890.5",
  ],
  ["negative", -1234.5, {}, "-1,234.50"],
];

describe("no locale renders as before", () => {
  it.each(NO_LOCALE)("%s", (_name, value, config, expected) => {
    expect(formatNumber(value, config)).toBe(expected);
  });

  it("axis compact, date and time-axis labels", () => {
    expect(formatAxisCompact(45200)).toBe("45.2K");
    expect(formatAxisCompact(-1200000)).toBe("-1.2M");
    expect(formatDate(Date.UTC(2016, 0, 3, 12))).toBe("Jan 3, 2016");
    const f = buildTimeAxisLabelFormatter();
    const d = new Date(2016, 0, 3, 14, 5, 9, 7).getTime();
    const at = (unit: string, i = 0, t = d) =>
      f(t, i, { time: { upperTimeUnit: unit } });
    expect(at("second")).toBe("14:05:09");
    expect(at("millisecond")).toBe("14:05:09.007");
    expect(at("hour")).toBe("14:05");
    expect(at("day")).toBe("Jan 3");
    expect(at("month")).toBe("Jan 2016");
    expect(at("month", 1, new Date(2016, 1, 1).getTime())).toBe("Feb");
  });

  it("an explicit English (US) reads exactly as no locale", () => {
    for (const [, value, config] of NO_LOCALE) {
      expect(formatNumber(value, { ...config, locale: "en-US" })).toBe(
        formatNumber(value, config),
      );
    }
  });
});

describe("percent figures", () => {
  const rows = [{ sales: 12345.6 }];
  const item = { name: "Q1", seriesName: "sales", value: 12.5, dataIndex: 0 };
  const tooltip = (locale?: string) =>
    buildPercentTooltipFormatter(["sales"], rows, locale)(item);

  it("with no locale read as toFixed did, and never print -0.0 for zero", () => {
    expect(formatOneDecimal(72.54)).toBe("72.5");
    expect(formatOneDecimal(100)).toBe("100.0");
    expect(formatOneDecimal(-0)).toBe("0.0");
    expect(tooltip()).toContain("12.5% (12345.6)");
  });

  it("writes an object cell as its text, never [object Object], and a missing one as nothing", () => {
    const tip = (cell: unknown) =>
      buildPercentTooltipFormatter(["sales"], [{ sales: cell }])(item);
    expect(tip({ region: "EU" })).toContain(
      "12.5% ({&quot;region&quot;:&quot;EU&quot;})",
    );
    expect(tip(null)).toContain("12.5% ()");
    expect(tip(undefined)).toContain("12.5% ()");
  });

  it("the stacked-percent tooltip writes both figures in the locale", () => {
    expect(tooltip("it-IT")).toContain(
      `${formatOneDecimal(12.5, "it-IT")}% (${formatNumber(12345.6, {
        context: "tooltip",
        locale: "it-IT",
      })})`,
    );
    expect(tooltip("it-IT")).toContain("12,5% (12.345,6)");
  });
});

describe("resolveLocale", () => {
  it("keeps a valid tag, canonicalised", () => {
    expect(resolveLocale("it-it")).toBe("it-IT");
  });
  it("falls back to no locale for a tag Intl rejects, or none", () => {
    expect(resolveLocale("not a tag")).toBeUndefined();
    expect(resolveLocale(undefined)).toBeUndefined();
    expect(resolveLocale("en-US")).toBeUndefined();
  });
  it("falls back for a well-formed tag Intl has no data for, never to the host", () => {
    expect(resolveLocale("zz")).toBeUndefined();
    expect(resolveLocale("zz-ZZ")).toBeUndefined();
  });
});

describe("canonicalLocale", () => {
  it("returns the canonical form of a supported tag, even en-US", () => {
    expect(canonicalLocale("it-it")).toBe("it-IT");
    expect(canonicalLocale("en-us")).toBe("en-US");
  });
  it("returns undefined for junk, unsupported or empty tags", () => {
    for (const tag of ["xx yy", "zz", "zz-ZZ", "", "it-IT,de-DE"]) {
      expect(canonicalLocale(tag)).toBeUndefined();
    }
  });
});

const IT = "it-IT";
const intl = (o: Intl.NumberFormatOptions, l = IT) =>
  new Intl.NumberFormat(l, o);

describe("formatNumber with a locale", () => {
  it("groups and marks decimals the way Intl does, on every digit", () => {
    expect(formatNumber(12345.6, { locale: IT })).toBe(
      intl({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
        12345.6,
      ),
    );
    expect(
      formatNumber("12345678901234567890.5", {
        numberFormat: "comma",
        locale: IT,
      }),
    ).toBe("12.345.678.901.234.567.890,5");
  });

  it("the scientific fallback past the digit cap uses the locale's mark", () => {
    const huge = "1.5e5000";
    expect(formatNumber(huge, { locale: IT })).toBe("1,5e5000");
    expect(formatNumber(huge)).toBe("1.5e5000");
  });

  it("plain keeps the locale's decimal mark and no grouping", () => {
    expect(formatNumber(1234.5, { numberFormat: "plain", locale: IT })).toBe(
      "1234,5",
    );
  });

  it("percent follows the locale", () => {
    const expected = intl({
      style: "percent",
      maximumFractionDigits: 2,
    }).format(0.2005);
    expect(formatNumber(0.2005, { numberFormat: "percent", locale: IT })).toBe(
      expected,
    );
    expect(expected).not.toBe("20.05%");
  });

  it("compact follows the locale's CLDR rules", () => {
    expect(formatNumber(1200000, { numberFormat: "compact", locale: IT })).toBe(
      intl({ notation: "compact" }).format(1200000),
    );
    expect(
      formatNumber(1200000, { numberFormat: "compact", locale: IT }),
    ).not.toBe("1.2M");
  });

  it("axis and label contexts follow the locale", () => {
    expect(formatNumber(1200000, { context: "axis", locale: IT })).toBe(
      intl({ notation: "compact", maximumFractionDigits: 1 }).format(1200000),
    );
    expect(formatNumber(1234567, { context: "label", locale: IT })).toBe(
      intl({ notation: "compact", maximumSignificantDigits: 3 }).format(
        1234567,
      ),
    );
  });

  it("tooltip default drops trailing zeros using the locale's mark", () => {
    expect(formatNumber(15000, { context: "tooltip", locale: IT })).toBe(
      "15.000",
    );
    expect(formatNumber(15000.1, { context: "tooltip", locale: IT })).toBe(
      "15.000,1",
    );
  });

  it("es-ES does not group four digits, as Intl does", () => {
    const expected = intl({ maximumFractionDigits: 20 }, "es-ES");
    expect(
      formatNumber(1234.5, { numberFormat: "comma", locale: "es-ES" }),
    ).toBe(expected.format(1234.5));
    expect(
      formatNumber(12345.6, { numberFormat: "comma", locale: "es-ES" }),
    ).toBe(expected.format(12345.6));
  });

  it("fr-FR groups with a narrow no-break space", () => {
    expect(
      formatNumber(1234567.5, { numberFormat: "comma", locale: "fr-FR" }),
    ).toBe(intl({ maximumFractionDigits: 20 }, "fr-FR").format(1234567.5));
  });

  it("an invalid tag falls back to no locale", () => {
    expect(formatNumber(12345.6, { locale: "not a tag" })).toBe("12,345.60");
  });

  it("the tooltip formatter carries the locale", () => {
    const html = buildTooltipFormatter({ locale: IT })({
      name: "a",
      value: 15000.5,
    });
    expect(html).toContain("15.000,5");
  });
});

describe("dates with a locale", () => {
  const ms = Date.UTC(2016, 0, 3, 12);
  it("formatDate follows the locale", () => {
    expect(formatDate(ms, IT)).toBe(
      new Intl.DateTimeFormat(IT, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(ms),
    );
    expect(formatDate(ms, IT)).not.toBe(formatDate(ms));
  });

  it("time-axis months follow the locale, times stay 24-hour", () => {
    const f = buildTimeAxisLabelFormatter(IT);
    const d = new Date(2016, 0, 3, 14, 5).getTime();
    expect(f(d, 0, { time: { upperTimeUnit: "month" } })).toBe(
      `${new Date(d).toLocaleString(IT, { month: "short" })} 2016`,
    );
    expect(f(d, 0, { time: { upperTimeUnit: "hour" } })).toBe("14:05");
    expect(f(d, 0, { time: { upperTimeUnit: "day" } })).toBe(
      new Intl.DateTimeFormat(IT, { month: "short", day: "numeric" }).format(d),
    );
  });
});
