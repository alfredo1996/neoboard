/**
 * The form with the real ParamSelector (#2779): the other form tests stub it,
 * and so cannot see what Radix reports from inside a <form>.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { canWrite: true } } }),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "dash-1" }) }));
let externalParams: Record<string, unknown> = {};
vi.mock("@/stores/parameter-store", () => ({
  useParameterValues: () => externalParams,
}));
const mutate = vi.fn();
vi.mock("@/hooks/use-write-query-execution", () => ({
  useWriteQueryExecution: () => ({ mutate, isPending: false }),
}));
vi.mock("@tanstack/react-query", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/hooks/use-seed-query", () => ({
  useSeedQuery: () => ({ options: [], loading: false, fetching: false }),
}));

import { FormWidgetRenderer } from "../form-widget-renderer";

describe("FormWidgetRenderer — a select with a value on load (#2779)", () => {
  it("keeps the dashboard parameter it starts from", () => {
    externalParams = { country: "IT" };
    render(
      <FormWidgetRenderer
        connectionId="c1"
        query="CREATE (n)"
        settings={{
          formFields: [
            {
              id: "country",
              label: "Country",
              parameterName: "country",
              parameterType: "select",
              staticOptions: "IT,FR",
            },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(mutate.mock.calls[0][0].params).toEqual({ param_country: "IT" });
  });
});
