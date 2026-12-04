import React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DashboardViewToolbar } from "@/components/dashboard-view-toolbar";
import { DashboardEditToolbar } from "@/components/dashboard-edit-toolbar";

vi.mock("@/components/dashboard-assign-panel", () => ({
  DashboardAssignPanel: () => <div data-testid="assign-panel" />,
}));

const viewProps = {
  dashboardId: "d1",
  name: "Movie Analytics",
  updatedAt: new Date(Date.now() - 3 * 60_000),
  updatedByName: "Alice Demo",
  widgetCount: 12,
  isPublic: false,
  isAdmin: true,
  onTogglePublic: vi.fn(),
  canEdit: true,
  isFetching: false,
  refetchInterval: false as const,
  onApplyInterval: vi.fn(),
  isEnteringEdit: false,
  onEdit: vi.fn(),
  onDashboards: vi.fn(),
};

const editProps = {
  dashboardId: "d1",
  name: "Movie Analytics",
  updatedAt: new Date(Date.now() - 3 * 60_000),
  updatedByName: "Alice Demo",
  widgetCount: 1,
  isAdmin: true,
  isPublic: true,
  onTogglePublic: vi.fn(),
  isSaving: false,
  onAddWidget: vi.fn(),
  onSave: vi.fn(),
  onLeave: vi.fn(),
  onCancel: vi.fn(),
  onDashboards: vi.fn(),
  onUndo: vi.fn(),
  onRedo: vi.fn(),
  canUndo: true,
  canRedo: true,
  locale: undefined as string | undefined,
  onLocaleChange: vi.fn(),
};

const crumbs = () => screen.getByRole("navigation", { name: "breadcrumb" });

describe("DashboardViewToolbar", () => {
  it("shows breadcrumb, title, meta and the view actions in the kit header", async () => {
    const onEdit = vi.fn();
    render(
      <DashboardViewToolbar
        {...viewProps}
        onEdit={onEdit}
        tabs={<div data-testid="tabs" />}
      />,
    );

    expect(
      within(crumbs()).getByRole("link", { name: "Dashboards" }),
    ).toHaveAttribute("href", "/");
    expect(crumbs()).toHaveTextContent("Movie Analytics");
    expect(
      screen.getByRole("heading", { level: 1, name: "Movie Analytics" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Updated/)).toHaveTextContent(
      /Updated .* by Alice Demo · 12 widgets/,
    );
    expect(screen.getByTestId("auto-refresh-trigger")).toBeInTheDocument();
    expect(screen.getByTestId("tabs")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Back/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Filters/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it("says Public in the meta when the dashboard is public", () => {
    render(<DashboardViewToolbar {...viewProps} isPublic />);
    expect(screen.getByText(/Updated/)).toHaveTextContent("· Public");
  });

  it("offers no auto-refresh or Edit to a viewer who cannot edit", () => {
    render(<DashboardViewToolbar {...viewProps} canEdit={false} />);
    expect(screen.queryByTestId("auto-refresh-trigger")).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
  });

  it("opens the sharing sheet from view mode, for admins only", async () => {
    const { unmount } = render(<DashboardViewToolbar {...viewProps} />);
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByTestId("assign-panel")).toBeInTheDocument();
    unmount();

    render(<DashboardViewToolbar {...viewProps} isAdmin={false} />);
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });

  it.each([
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
    ["Shift", { shiftKey: true }],
    ["middle", { button: 1 }],
  ])(
    "%s-click on the Dashboards crumb keeps the browser's own link",
    (_, init) => {
      const onDashboards = vi.fn();
      render(
        <DashboardViewToolbar {...viewProps} onDashboards={onDashboards} />,
      );
      const notPrevented = fireEvent.click(
        screen.getByRole("link", { name: "Dashboards" }),
        init,
      );
      expect(notPrevented).toBe(true);
      expect(onDashboards).not.toHaveBeenCalled();
    },
  );
});

describe("custom auto-refresh interval typing (#2293)", () => {
  it.each(["5", "10"])(
    "typing %s then Enter applies it, not a typeahead menu item",
    async (typed) => {
      const onApplyInterval = vi.fn();
      render(
        <DashboardViewToolbar
          {...viewProps}
          onApplyInterval={onApplyInterval}
        />,
      );
      await userEvent.click(screen.getByTestId("auto-refresh-trigger"));
      const input = screen.getByTestId("custom-interval-input");
      await userEvent.click(input);
      await userEvent.keyboard(typed);
      await userEvent.keyboard("{Enter}");
      expect(onApplyInterval).toHaveBeenCalledWith(Number(typed));
      expect(onApplyInterval).toHaveBeenCalledTimes(1);
    },
  );

  // UX-12 (#2334): below the 5 s minimum, say so instead of doing nothing.
  it.each(["2", "4", "0"])(
    "typing %s then Set shows the minimum, keeps the menu open and applies nothing",
    async (typed) => {
      const onApplyInterval = vi.fn();
      render(
        <DashboardViewToolbar
          {...viewProps}
          onApplyInterval={onApplyInterval}
        />,
      );
      await userEvent.click(screen.getByTestId("auto-refresh-trigger"));
      await userEvent.type(screen.getByTestId("custom-interval-input"), typed);
      await userEvent.click(screen.getByTestId("custom-interval-apply"));
      expect(screen.getByText("Minimum is 5 seconds")).toBeInTheDocument();
      // The input says it is invalid and points at the message (#2334).
      const input = screen.getByTestId("custom-interval-input");
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAccessibleDescription("Minimum is 5 seconds");
      expect(onApplyInterval).not.toHaveBeenCalled();
    },
  );

  it("clears the minimum message once the value is edited, and 5 applies", async () => {
    const onApplyInterval = vi.fn();
    render(
      <DashboardViewToolbar {...viewProps} onApplyInterval={onApplyInterval} />,
    );
    await userEvent.click(screen.getByTestId("auto-refresh-trigger"));
    const input = screen.getByTestId("custom-interval-input");
    await userEvent.type(input, "2");
    await userEvent.click(screen.getByTestId("custom-interval-apply"));
    expect(screen.getByText("Minimum is 5 seconds")).toBeInTheDocument();
    await userEvent.type(input, "{Backspace}5");
    expect(screen.queryByText("Minimum is 5 seconds")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("custom-interval-apply"));
    expect(onApplyInterval).toHaveBeenCalledExactlyOnceWith(5);
  });
});

describe("header filters slot (#2297)", () => {
  it("puts the Filters control first in the view header's actions", () => {
    render(
      <DashboardViewToolbar
        {...viewProps}
        filters={<button type="button">Filters</button>}
      />,
    );
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names.indexOf("Filters")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("Filters")).toBeLessThan(names.indexOf("Share"));
  });

  it("does the same in the edit header", () => {
    render(
      <DashboardEditToolbar
        {...editProps}
        filters={<button type="button">Filters</button>}
      />,
    );
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names.indexOf("Filters")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("Filters")).toBeLessThan(names.indexOf("Sharing"));
  });
});

describe("edit header order and Dashboard settings (#2483)", () => {
  // jsdom lacks what a Radix Select asks of the pointer and the scroller.
  beforeAll(() => {
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;
  });

  it("reads Undo, Redo · Add page, Add Widget · Filters, Sharing, Settings · Cancel, Save", () => {
    render(
      <DashboardEditToolbar
        {...editProps}
        onAddPage={vi.fn()}
        filters={<button type="button">Filters</button>}
      />,
    );
    // Cancel and Save carry a shortcut hint after their text.
    const wanted = [
      "Undo",
      "Redo",
      "Add page",
      "Add Widget",
      "Filters",
      "Sharing",
      "Dashboard settings",
      "Cancel",
      "Save",
    ];
    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "")
      .flatMap((n) => wanted.filter((w) => n.startsWith(w)));
    expect(names).toEqual([
      "Undo",
      "Redo",
      "Add page",
      "Add Widget",
      "Filters",
      "Sharing",
      "Dashboard settings",
      "Cancel",
      "Save",
    ]);
  });

  it("names the icon-only Settings button, with no visible label", () => {
    render(<DashboardEditToolbar {...editProps} />);
    const button = screen.getByRole("button", { name: "Dashboard settings" });
    expect(button).toHaveAttribute("title", "Dashboard settings");
    expect(button).toHaveTextContent("");
  });

  it("opens the sheet with the locale, a Reads as line, and reports a pick", async () => {
    const onLocaleChange = vi.fn();
    render(
      <DashboardEditToolbar
        {...editProps}
        locale="it-IT"
        onLocaleChange={onLocaleChange}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Dashboard settings" }),
    );
    const sheet = await screen.findByRole("dialog", {
      name: "Dashboard settings",
    });
    const select = within(sheet).getByRole("combobox", {
      name: "Numbers and dates",
    });
    expect(select).toHaveTextContent("Italiano");
    expect(within(sheet).getByTestId("locale-sample")).toHaveTextContent(
      new Intl.NumberFormat("it-IT").format(12345.6),
    );

    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole("option", { name: "Deutsch" }),
    );
    expect(onLocaleChange).toHaveBeenCalledWith("de-DE");
  });

  it("lists a stored tag that is not one of the six, as it is", async () => {
    render(<DashboardEditToolbar {...editProps} locale="pt-BR" />);
    await userEvent.click(
      screen.getByRole("button", { name: "Dashboard settings" }),
    );
    const sheet = await screen.findByRole("dialog", {
      name: "Dashboard settings",
    });
    expect(
      within(sheet).getByRole("combobox", { name: "Numbers and dates" }),
    ).toHaveTextContent("pt-BR");
  });
});

describe("DashboardEditToolbar", () => {
  describe("Undo and Redo (#2353)", () => {
    it("names both buttons, with the shortcut in the tooltip, and calls the handlers", async () => {
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      render(
        <DashboardEditToolbar {...editProps} onUndo={onUndo} onRedo={onRedo} />,
      );
      const undo = screen.getByRole("button", { name: "Undo" });
      const redo = screen.getByRole("button", { name: "Redo" });
      expect(undo).toHaveAttribute("title", "Undo (Cmd+Z)");
      expect(redo).toHaveAttribute("title", "Redo (Cmd+Shift+Z)");
      await userEvent.click(undo);
      expect(onUndo).toHaveBeenCalledOnce();
      expect(onRedo).not.toHaveBeenCalled();
      await userEvent.click(redo);
      expect(onRedo).toHaveBeenCalledOnce();
    });

    it.each([
      ["nothing to undo", { canUndo: false }, ["Undo"], ["Redo"]],
      ["nothing to redo", { canRedo: false }, ["Redo"], ["Undo"]],
      ["a save in flight", { isSaving: true }, ["Undo", "Redo"], []],
    ])("disables the right buttons for %s", (_n, props, off, on) => {
      render(<DashboardEditToolbar {...editProps} {...props} />);
      const state = (name: string) =>
        screen.getByRole("button", { name }).hasAttribute("disabled");
      expect(off.map(state)).toEqual(off.map(() => true));
      expect(on.map(state)).toEqual(on.map(() => false));
    });
  });

  it("shows the name as the title, the Editing crumb, meta and the edit actions", async () => {
    const onSave = vi.fn();
    const onAddWidget = vi.fn();
    render(
      <DashboardEditToolbar
        {...editProps}
        onSave={onSave}
        onAddWidget={onAddWidget}
        tabs={<div data-testid="tabs" />}
      />,
    );

    expect(
      screen.getByRole("heading", { level: 1, name: "Movie Analytics" }),
    ).toBeInTheDocument();
    const current = crumbs().querySelector('[aria-current="page"]');
    expect(current).toHaveTextContent("Editing");
    expect(screen.getByText(/Updated/)).toHaveTextContent("· 1 widget");
    expect(screen.getByRole("button", { name: /Sharing/ })).toBeInTheDocument();
    expect(screen.getByTestId("tabs")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Back/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Filters/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /Add Widget/ }));
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));
    expect(onAddWidget).toHaveBeenCalledOnce();
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("offers Add page only when the page has no tabs row of its own", async () => {
    const onAddPage = vi.fn();
    const { rerender } = render(<DashboardEditToolbar {...editProps} />);
    expect(screen.queryByRole("button", { name: /Add page/ })).toBeNull();

    rerender(<DashboardEditToolbar {...editProps} onAddPage={onAddPage} />);
    await userEvent.click(screen.getByRole("button", { name: /Add page/ }));
    expect(onAddPage).toHaveBeenCalledOnce();
  });

  it("has a Cancel button before Save, with the Cmd+E hint, that calls onCancel", async () => {
    const onCancel = vi.fn();
    render(<DashboardEditToolbar {...editProps} onCancel={onCancel} />);

    const cancel = screen.getByRole("button", { name: "Cancel" });
    const save = screen.getByRole("button", { name: /Save/ });
    expect(cancel.querySelector("kbd")).toHaveTextContent(/⌘E|Ctrl E/);
    expect(
      cancel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("keeps Add page and Add Widget named when icon-only, and hides the hints below 2xl", () => {
    render(<DashboardEditToolbar {...editProps} onAddPage={vi.fn()} />);
    for (const name of ["Add page", "Add Widget"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-label",
        name,
      );
    }
    for (const name of ["Add page", "Add Widget"]) {
      const label = screen.getByRole("button", { name }).querySelector("span");
      expect(label?.className).toMatch(/\bhidden xl:inline\b/);
    }
    for (const kbd of document.querySelectorAll("kbd")) {
      expect(kbd.parentElement?.className).toMatch(/\b2xl:contents\b/);
    }
  });

  it("disables Cancel while a save is in flight", () => {
    render(<DashboardEditToolbar {...editProps} isSaving />);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("leaves edit mode through the dashboard's crumb", async () => {
    const onLeave = vi.fn();
    render(<DashboardEditToolbar {...editProps} onLeave={onLeave} />);

    await userEvent.click(
      within(crumbs()).getByRole("link", { name: "Movie Analytics" }),
    );
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it("calls onDashboards from the Dashboards crumb, for the caller to ask first", async () => {
    const onDashboards = vi.fn();
    render(<DashboardEditToolbar {...editProps} onDashboards={onDashboards} />);
    await userEvent.click(screen.getByRole("link", { name: "Dashboards" }));
    expect(onDashboards).toHaveBeenCalledOnce();
  });

  it.each([
    ["Dashboards", "onDashboards"],
    ["Movie Analytics", "onLeave"],
  ] as const)(
    "Cmd-click on the %s crumb keeps the browser's own link",
    (name, handler) => {
      const fn = vi.fn();
      render(<DashboardEditToolbar {...editProps} {...{ [handler]: fn }} />);
      const notPrevented = fireEvent.click(
        within(crumbs()).getByRole("link", { name }),
        { metaKey: true },
      );
      expect(notPrevented).toBe(true);
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it("hides Sharing from non-admins", () => {
    render(<DashboardEditToolbar {...editProps} isAdmin={false} />);
    expect(screen.queryByRole("button", { name: /Sharing/ })).toBeNull();
  });
});
