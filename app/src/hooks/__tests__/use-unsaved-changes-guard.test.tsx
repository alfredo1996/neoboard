import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useUnsavedChangesWarning } from "../use-unsaved-changes-warning";
import { useDashboardStore } from "../../stores/dashboard-store";
import {
  editorSnapshot,
  useWidgetEditorStore,
} from "../../stores/widget-editor-store";

// #2325: one guard for every way out of a dirty editor.
const layout = {
  version: 2 as const,
  pages: [{ id: "p1", title: "Page 1", widgets: [], gridLayout: [] }],
};

// jsdom does not pop on its own: landing on the editor's entry is its state.
function popstate() {
  window.history.replaceState(null, "", window.location.href);
  act(() => {
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
}

function makeDirty() {
  act(() => useDashboardStore.getState().addPage());
}

describe("useUnsavedChangesWarning (#2325)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useWidgetEditorStore.setState({ openedWith: null });
    useDashboardStore.getState().reset();
    useDashboardStore.getState().setLayout(layout);
    window.history.replaceState(null, "", "/d1/edit");
  });

  it("requestNavigation passes when clean and holds the url when dirty", () => {
    const { result } = renderHook(() => useUnsavedChangesWarning());
    expect(result.current.requestNavigation("/x")).toBe(true);
    makeDirty();
    let allowed = true;
    act(() => {
      allowed = result.current.requestNavigation("/x");
    });
    expect(allowed).toBe(false);
    expect(result.current.showNavWarning).toBe(true);
  });

  it("confirming runs the caller's own leave action", () => {
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    const onLeave = vi.fn();
    act(() => {
      result.current.requestNavigation("/login", onLeave);
    });
    act(() => result.current.confirmNavigation());
    expect(onLeave).toHaveBeenCalledOnce();
  });

  // A full page load: Next adds no prefix to it (#2691).
  it.each([
    ["", "/x"],
    ["/reports", "/reports/x"],
  ])("confirming, built for %j, leaves to %s", (base, expected) => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", base);
    const assign = vi.fn();
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    act(() => {
      result.current.requestNavigation("/x");
    });
    vi.stubGlobal("location", {
      pathname: "/d1/edit",
      set href(v: string) {
        assign(v);
      },
    });
    act(() => result.current.confirmNavigation());
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    expect(assign).toHaveBeenCalledWith(expected);
  });

  it("holds one same-URL entry while dirty, so Back keeps the editor URL", () => {
    const before = window.history.length;
    renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    makeDirty();
    expect(window.history).toHaveLength(before + 1);
    expect(window.location.pathname).toBe("/d1/edit");
  });

  it("a popstate opens the warning and Stay puts the held entry back", () => {
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    const len = window.history.length;
    popstate();
    expect(result.current.showNavWarning).toBe(true);
    expect(window.location.pathname).toBe("/d1/edit");
    expect(window.history).toHaveLength(len);
    act(() => result.current.cancelNavigation());
    expect(window.history).toHaveLength(len + 1);
  });

  it("after Leave a second popstate does not warn again (the loop)", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    popstate();
    act(() => result.current.confirmNavigation());
    expect(back).toHaveBeenCalledOnce();
    popstate();
    expect(result.current.showNavWarning).toBe(false);
  });

  it("Leave drops the edits so the next Edit starts from the saved page", () => {
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    popstate();
    act(() => result.current.confirmNavigation());
    expect(useDashboardStore.getState().savedLayout).toBeNull();
  });

  it("a second dirty session on the same instance is guarded again", () => {
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    popstate();
    act(() => result.current.confirmNavigation());
    popstate(); // the back() lands
    act(() => useDashboardStore.getState().setLayout(layout));
    makeDirty();
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    popstate();
    expect(result.current.showNavWarning).toBe(true);
  });

  it("a later dirty editor on another dashboard holds a new entry", () => {
    renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    act(() => useDashboardStore.getState().markSaved());
    // A clean router.push out: Next writes its own state, the marker is gone.
    window.history.pushState(null, "", "/d2/edit");
    act(() => useDashboardStore.getState().setLayout(layout));
    const len = window.history.length;
    makeDirty();
    expect(window.history).toHaveLength(len + 1);
  });

  it("an abandoned dialog does not leave an old exit armed", () => {
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    const onLeave = vi.fn();
    act(() => {
      result.current.requestNavigation("/login", onLeave);
    });
    act(() => result.current.setShowNavWarning(false)); // Escape
    popstate();
    act(() => result.current.confirmNavigation());
    expect(onLeave).not.toHaveBeenCalled();
  });

  it("re-marks the entry Next overwrote instead of pushing a second", () => {
    renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    const len = window.history.length;
    // router.replace: Next writes its own state, the marker is gone.
    window.history.replaceState({ __NA: true }, "", "/d1/edit");
    makeDirty();
    expect(window.history).toHaveLength(len);
    expect(window.history.state.__nbGuard).toBe(true);
  });

  it("a Back-Leave that goes nowhere leaves beforeunload guarded", () => {
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    popstate();
    act(() => result.current.confirmNavigation());
    // no landing popstate: the editor was the tab's first entry
    act(() => useDashboardStore.getState().setLayout(layout));
    makeDirty();
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it("a rejecting onLeave leaves beforeunload guarded", async () => {
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    act(() => {
      result.current.requestNavigation("/login", () =>
        Promise.reject(new Error("x")),
      );
    });
    await act(async () => result.current.confirmNavigation());
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it("Back past the editor is a Leave, not a question", () => {
    const { result } = renderHook(() => useUnsavedChangesWarning());
    makeDirty();
    window.history.replaceState(null, "", "/d1"); // both entries popped
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(result.current.showNavWarning).toBe(false);
    expect(useDashboardStore.getState().savedLayout).toBeNull();
  });

  // #2790: what is typed in the widget editor is unsaved work too.
  function editInEditor() {
    act(() => {
      useWidgetEditorStore.getState().resetForAdd();
      useWidgetEditorStore.setState({
        openedWith: editorSnapshot(useWidgetEditorStore.getState()),
      });
    });
    act(() => useWidgetEditorStore.getState().setTitle("typed"));
  }

  function leavePrevented() {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  }

  it("guards an edited widget editor over a clean dashboard", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    const before = window.history.length;
    expect(leavePrevented()).toBe(false);
    editInEditor();
    expect(leavePrevented()).toBe(true);
    expect(window.history).toHaveLength(before + 1);
    popstate();
    expect(result.current.showNavWarning).toBe(true);

    const len = window.history.length;
    act(() => result.current.confirmNavigation());
    // Discarded, both of them: nothing is held again on the way out.
    expect(window.history).toHaveLength(len);
    expect(back).toHaveBeenCalledOnce();
    expect(leavePrevented()).toBe(false);
    popstate();
    expect(result.current.showNavWarning).toBe(false);
    // A back() that went nowhere leaves the editor open: what is typed next
    // is guarded again.
    act(() => useWidgetEditorStore.getState().setTitle("typed after"));
    expect(leavePrevented()).toBe(true);
  });

  it("Back past a held entry whose edits were dropped goes on, unasked", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const { result } = renderHook(() => useUnsavedChangesWarning());
    editInEditor();
    act(() => useWidgetEditorStore.setState({ openedWith: null }));
    popstate();
    expect(result.current.showNavWarning).toBe(false);
    expect(back).toHaveBeenCalledOnce();
  });
});
