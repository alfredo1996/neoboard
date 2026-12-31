import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ToolListItem } from "@/hooks/use-tools";

// The Tools tab (#2419): one row a tool, the switch in the row, a refusal said
// aloud (F3, V1, V2).
const { mockUpdate, mockRemove, mockToast, state } = vi.hoisted(() => ({
  mockUpdate: vi.fn(),
  mockRemove: vi.fn(),
  mockToast: vi.fn(),
  state: { tools: [] as unknown[] },
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: "admin" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/use-tools", () => ({
  useCanManageTools: () => true,
  useTools: () => ({ data: state.tools, isLoading: false }),
  useUpdateTool: () => ({ mutateAsync: mockUpdate }),
  useDeleteTool: () => ({ mutateAsync: mockRemove }),
}));
vi.mock("@/hooks/use-connectors", () => ({
  useConnectors: () => ({ data: [{ type: "kind-a", label: "Kind A" }] }),
}));
vi.mock("../tool-dialog", () => ({ ToolDialog: () => null }));
vi.mock("../../settings-tabs", () => ({ SettingsTabs: () => null }));
vi.mock("@neoboard/components", async (orig) => ({
  ...(await orig<typeof import("@neoboard/components")>()),
  useToast: () => ({ toast: mockToast }),
}));

import ToolsPage from "../page";

const NAME = `saved_${"a".repeat(48)}`;
const tool = (over: Partial<ToolListItem>): ToolListItem => ({
  id: "t1",
  slug: "a".repeat(48),
  name: NAME,
  description: "Movies in a year.",
  enabled: true,
  templateId: "tpl",
  templateName: "Actors per movie",
  connectionId: "c1",
  connectionName: "Movies",
  connectionType: "kind-a",
  database: null,
  params: {},
  paramNames: ["year"],
  createdByName: "Dana Manager",
  createdAt: null,
  canChange: true,
  ...over,
});

describe("ToolsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.tools = [tool({})];
  });

  it("shows the whole tool name and one meta line with the creator (V1, V3)", () => {
    render(<ToolsPage />);
    expect(screen.getByText(NAME)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Query: Actors per movie · Movies (Kind A) · 1 parameter · by Dana Manager",
      ),
    ).toBeInTheDocument();
  });

  it.each(["/reports", ""])(
    "names the assistant address, built for %j (#2691)",
    (base) => {
      vi.stubEnv("NEXT_PUBLIC_BASE_PATH", base);
      render(<ToolsPage />);
      expect(
        screen.getByText(
          `Saved queries an assistant can call by name at ${base}/api/mcp with an API key. Every tool runs read-only.`,
        ),
      ).toBeInTheDocument();
      vi.unstubAllEnvs();
    },
  );

  it("switches a tool off from a switch in its row, named for the tool (V2)", async () => {
    mockUpdate.mockResolvedValue({});
    render(<ToolsPage />);
    fireEvent.click(screen.getByRole("switch", { name: NAME }));
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({ id: "t1", enabled: false }),
    );
  });

  it("says so when the switch is refused, instead of staying silent (F3)", async () => {
    mockUpdate.mockRejectedValue(new Error("Forbidden"));
    render(<ToolsPage />);
    fireEvent.click(screen.getByRole("switch", { name: NAME }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Failed to switch the tool",
          description: "Forbidden",
          variant: "destructive",
        }),
      ),
    );
  });

  it("disables the switch of a tool on a connection this person cannot use, with the reason (F3, V2)", () => {
    state.tools = [tool({ canChange: false })];
    render(<ToolsPage />);
    expect(screen.getByRole("switch", { name: NAME })).toBeDisabled();
    expect(screen.getByText(/connection you cannot use/i)).toBeInTheDocument();
  });

  it("says so when a delete is refused (F3)", async () => {
    mockRemove.mockRejectedValue(new Error("Forbidden"));
    render(<ToolsPage />);
    const trigger = screen.getByRole("button", {
      name: `Tool actions for ${NAME}`,
    });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete tool" }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Failed to delete the tool",
          variant: "destructive",
        }),
      ),
    );
  });
});
