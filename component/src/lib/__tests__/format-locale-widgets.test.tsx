import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import type { ColumnDef } from "@tanstack/react-table";
import { FormatLocaleProvider } from "../format-locale";
import { SingleValueChart } from "../../charts/single-value-chart";
import { DataGrid } from "../../components/composed/data-grid";
import { PropertyPanel } from "../../components/composed/property-panel";

/**
 * What the widgets that are not ECharts print under a dashboard locale
 * (#2483). Expectations come from `Intl`, which writes Italian its own way.
 */
const IT = "it-IT";
const withLocale = (ui: React.ReactNode, locale?: string) => (
  <FormatLocaleProvider locale={locale}>{ui}</FormatLocaleProvider>
);

describe("single value", () => {
  const fmt = (n: number) =>
    new Intl.NumberFormat(IT, { maximumFractionDigits: 20 }).format(n);

  it("reads the locale's decimal mark", () => {
    render(
      withLocale(<SingleValueChart value={20.05} numberFormat="comma" />, IT),
    );
    expect(screen.getByText(fmt(20.05))).toBeInTheDocument();
    expect(fmt(20.05)).toBe("20,05");
  });

  it("reads as before with no locale", () => {
    render(withLocale(<SingleValueChart value={20.05} numberFormat="comma" />));
    expect(screen.getByText("20.05")).toBeInTheDocument();
  });
});

describe("data grid", () => {
  interface Row {
    gross: number;
  }
  const columns: ColumnDef<Row, unknown>[] = [
    { accessorKey: "gross", header: "Gross" },
  ];
  const data: Row[] = [{ gross: 12345.6 }, { gross: 2000 }];
  const two = new Intl.NumberFormat(IT, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  it("prints cells in the locale", () => {
    render(
      withLocale(
        <DataGrid
          columns={columns}
          data={data}
          numberFormat="comma"
          decimalPlaces={2}
        />,
        IT,
      ),
    );
    expect(screen.getByText(two.format(12345.6))).toBeInTheDocument();
    expect(screen.queryByText("12,345.60")).not.toBeInTheDocument();
  });

  it("prints cells as before with no locale", () => {
    render(
      withLocale(
        <DataGrid
          columns={columns}
          data={data}
          numberFormat="comma"
          decimalPlaces={2}
        />,
      ),
    );
    expect(screen.getByText("12,345.60")).toBeInTheDocument();
  });
});

describe("graph inspector property panel", () => {
  it("groups a long number the way the locale does", () => {
    render(
      withLocale(
        <PropertyPanel items={[{ key: "n", value: 63000000.5 }]} />,
        IT,
      ),
    );
    expect(
      screen.getByText(
        new Intl.NumberFormat(IT, { maximumFractionDigits: 20 }).format(
          63000000.5,
        ),
      ),
    ).toBeInTheDocument();
  });

  it("writes a small number's decimal mark, and never groups a year", () => {
    render(
      withLocale(
        <PropertyPanel
          items={[
            { key: "a", value: 20.05 },
            { key: "b", value: 1964 },
          ]}
        />,
        IT,
      ),
    );
    expect(screen.getByText("20,05")).toBeInTheDocument();
    expect(screen.getByText("1964")).toBeInTheDocument();
  });

  it("keeps en-US with no locale", () => {
    render(
      withLocale(<PropertyPanel items={[{ key: "n", value: 63000000.5 }]} />),
    );
    expect(screen.getByText("63,000,000.5")).toBeInTheDocument();
  });
});
