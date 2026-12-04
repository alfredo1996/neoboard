import { create } from "zustand";
import type {
  DashboardLayoutV2,
  DashboardPage,
  DashboardWidget,
  GridLayoutItem,
} from "@/lib/db/schema";
import { randomId } from "@/lib/random-id";

interface DashboardState {
  layout: DashboardLayoutV2;
  savedLayout: DashboardLayoutV2 | null;
  /** Tracks whether any mutation has occurred since the last save/load.
   *  Avoids O(n) JSON.stringify comparison on every check. */
  _dirty: boolean;
  activePageIndex: number;
  /** The layout object last loaded or saved, by reference: the dashboard is
   *  clean exactly when `layout` is this object (#2353). */
  _savedRef: DashboardLayoutV2 | null;
  /** Undo/redo steps (#2353). `layout` is the layout to restore. */
  past: HistoryStep[];
  future: HistoryStep[];

  // Undo / redo
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  clearHistory: () => void;

  // Layout
  setLayout: (layout: DashboardLayoutV2, initialPageIndex?: number) => void;
  reset: () => void;

  // Unsaved changes tracking
  hasUnsavedChanges: () => boolean;
  /** Marks `submitted` (the layout that was sent) saved; an edit made since stays unsaved. */
  markSaved: (submitted?: DashboardLayoutV2) => void;

  // Page management
  setActivePage: (index: number) => void;
  addPage: () => void;
  removePage: (index: number) => void;
  renamePage: (index: number, title: string) => void;
  reorderPages: (fromIndex: number, toIndex: number) => void;

  // Dashboard settings (#2483)
  setLocale: (locale: string | undefined) => void;

  // Widget management (operate on active page)
  addWidget: (widget: DashboardWidget, gridItem: GridLayoutItem) => void;
  removeWidget: (widgetId: string) => void;
  updateWidget: (widgetId: string, updates: Partial<DashboardWidget>) => void;
  updateGridLayout: (gridLayout: GridLayoutItem[]) => void;
  duplicateWidget: (widgetId: string) => void;
}

interface HistoryStep {
  layout: DashboardLayoutV2;
  pageBefore: number;
  pageAfter: number;
}

const HISTORY_CAP = 50;

const defaultPage = (): DashboardPage => ({
  id: randomId(),
  title: "Page 1",
  widgets: [],
  gridLayout: [],
});

const emptyLayout: DashboardLayoutV2 = {
  version: 2,
  pages: [defaultPage()],
};

function updatePage(
  pages: DashboardPage[],
  index: number,
  updater: (page: DashboardPage) => DashboardPage,
): DashboardPage[] {
  return pages.map((p, i) => (i === index ? updater(p) : p));
}

/** Order-independent comparison of grid positions ({i,x,y,w,h}). */
function sameGridLayout(a: GridLayoutItem[], b: GridLayoutItem[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((item) => [item.i, item]));
  return a.every((item) => {
    const other = byId.get(item.i);
    return (
      !!other &&
      other.x === item.x &&
      other.y === item.y &&
      other.w === item.w &&
      other.h === item.h
    );
  });
}

function withActivePage(
  state: DashboardState,
  updater: (p: DashboardPage) => DashboardPage,
): { layout: DashboardLayoutV2 } {
  return {
    layout: {
      ...state.layout,
      pages: updatePage(state.layout.pages, state.activePageIndex, updater),
    },
  };
}

/** What an action returns to make a change; `null` is a no-op. */
type Change = { layout: DashboardLayoutV2; activePageIndex?: number } | null;

export const useDashboardStore = create<DashboardState>((set, get) => {
  /** The one path every mutating action takes: applies the change and records
   *  an undo step, only when the layout object actually changed (#2353). */
  const commit = (fn: (state: DashboardState) => Change) =>
    set((state) => {
      const change = fn(state);
      if (!change) return state;
      const activePageIndex = change.activePageIndex ?? state.activePageIndex;
      return {
        layout: change.layout,
        activePageIndex,
        _dirty: change.layout !== state._savedRef,
        past: [
          ...state.past.slice(-(HISTORY_CAP - 1)),
          {
            layout: state.layout,
            pageBefore: state.activePageIndex,
            pageAfter: activePageIndex,
          },
        ],
        future: [],
      };
    });

  /** Move one step between the stacks; `to` is the page to show. */
  const travel = (from: "past" | "future") =>
    set((state) => {
      const stack = state[from];
      const step = stack.at(-1);
      if (!step) return state;
      const toFuture = from === "past";
      const showPage = toFuture ? step.pageBefore : step.pageAfter;
      const moved: HistoryStep = { ...step, layout: state.layout };
      const other = toFuture ? state.future : state.past;
      return {
        layout: step.layout,
        activePageIndex: Math.max(
          0,
          Math.min(showPage, step.layout.pages.length - 1),
        ),
        _dirty: step.layout !== state._savedRef,
        [from]: stack.slice(0, -1),
        [toFuture ? "future" : "past"]: [...other, moved].slice(-HISTORY_CAP),
      };
    });

  return {
    layout: emptyLayout,
    savedLayout: null,
    _savedRef: null,
    _dirty: false,
    activePageIndex: 0,
    past: [],
    future: [],

    undo: () => travel("past"),
    redo: () => travel("future"),
    canUndo: () => get().past.length > 0,
    canRedo: () => get().future.length > 0,
    clearHistory: () => set({ past: [], future: [] }),

    setLayout: (layout, initialPageIndex = 0) =>
      set({
        layout,
        savedLayout: structuredClone(layout),
        _savedRef: layout,
        _dirty: false,
        past: [],
        future: [],
        // Clamp both ends: `?page=` arrives as an arbitrary string, and a
        // negative index rendered a blank dashboard instead of page 1 (#1371).
        activePageIndex: Math.max(
          0,
          Math.min(
            isNaN(initialPageIndex) ? 0 : initialPageIndex,
            layout.pages.length - 1,
          ),
        ),
      }),
    reset: () =>
      set({
        layout: emptyLayout,
        savedLayout: null,
        _savedRef: null,
        _dirty: false,
        activePageIndex: 0,
        past: [],
        future: [],
      }),

    // Unsaved changes tracking — uses dirty flag for O(1) checks
    hasUnsavedChanges: () => {
      const { savedLayout, _dirty } = get();
      if (savedLayout === null) return false;
      return _dirty;
    },
    markSaved: (submitted) =>
      set((state) => {
        const saved = submitted ?? state.layout;
        return {
          savedLayout: structuredClone(saved),
          _savedRef: saved,
          _dirty: state.layout !== saved,
        };
      }),

    // ── Page management ──────────────────────────────────────────────

    setActivePage: (index) => set({ activePageIndex: index }),

    addPage: () =>
      commit((state) => {
        const n = state.layout.pages.length + 1;
        const newPage: DashboardPage = {
          id: randomId(),
          title: `Page ${n}`,
          widgets: [],
          gridLayout: [],
        };
        return {
          layout: { ...state.layout, pages: [...state.layout.pages, newPage] },
          activePageIndex: state.layout.pages.length,
        };
      }),

    removePage: (index) =>
      commit((state) => {
        if (state.layout.pages.length <= 1) return null;
        const pages = state.layout.pages.filter((_, i) => i !== index);
        return {
          layout: { ...state.layout, pages },
          activePageIndex: Math.min(state.activePageIndex, pages.length - 1),
        };
      }),

    renamePage: (index, title) =>
      commit((state) => {
        const page = state.layout.pages[index];
        if (!page || page.title === title) return null;
        return {
          layout: {
            ...state.layout,
            pages: updatePage(state.layout.pages, index, (p) => ({
              ...p,
              title,
            })),
          },
        };
      }),

    reorderPages: (fromIndex, toIndex) =>
      commit((state) => {
        const pageCount = state.layout.pages.length;
        const valid =
          Number.isInteger(fromIndex) &&
          Number.isInteger(toIndex) &&
          fromIndex >= 0 &&
          toIndex >= 0 &&
          fromIndex < pageCount &&
          toIndex < pageCount;
        if (!valid || fromIndex === toIndex) return null;
        const pages = [...state.layout.pages];
        const [moved] = pages.splice(fromIndex, 1);
        if (!moved) return null;
        pages.splice(toIndex, 0, moved);
        let newActive = state.activePageIndex;
        if (state.activePageIndex === fromIndex) {
          newActive = toIndex;
        } else if (
          fromIndex < state.activePageIndex &&
          toIndex >= state.activePageIndex
        ) {
          newActive = state.activePageIndex - 1;
        } else if (
          fromIndex > state.activePageIndex &&
          toIndex <= state.activePageIndex
        ) {
          newActive = state.activePageIndex + 1;
        }
        return {
          layout: { ...state.layout, pages },
          activePageIndex: newActive,
        };
      }),

    // ── Dashboard settings ───────────────────────────────────────────

    // Part of the layout, so Save keeps it, Cancel drops it and undo steps
    // over it (#2483).
    setLocale: (locale) =>
      commit((state) => {
        if (state.layout.settings?.locale === locale) return null;
        return {
          layout: {
            ...state.layout,
            settings: { ...state.layout.settings, locale },
          },
        };
      }),

    // ── Widget management (active page) ──────────────────────────────

    addWidget: (widget, gridItem) =>
      commit((state) =>
        withActivePage(state, (p) => ({
          ...p,
          widgets: [...p.widgets, widget],
          gridLayout: [...p.gridLayout, gridItem],
        })),
      ),

    removeWidget: (widgetId) =>
      commit((state) =>
        withActivePage(state, (p) => ({
          ...p,
          widgets: p.widgets.filter((w) => w.id !== widgetId),
          gridLayout: p.gridLayout.filter((g) => g.i !== widgetId),
        })),
      ),

    updateWidget: (widgetId, updates) =>
      commit((state) =>
        withActivePage(state, (p) => ({
          ...p,
          widgets: p.widgets.map((w) =>
            w.id === widgetId ? { ...w, ...updates } : w,
          ),
        })),
      ),

    updateGridLayout: (gridLayout) =>
      commit((state) => {
        // react-grid-layout fires onLayoutChange on mount and breakpoint reflow,
        // not only on user edits. Skip no-op updates so those don't mark the
        // dashboard dirty (and can't clobber the saved layout on save).
        const active = state.layout.pages[state.activePageIndex];
        if (active && sameGridLayout(active.gridLayout, gridLayout)) {
          return null;
        }
        return withActivePage(state, (p) => ({ ...p, gridLayout }));
      }),

    duplicateWidget: (widgetId) =>
      commit((state) => {
        const page = state.layout.pages[state.activePageIndex];
        const source = page.widgets.find((w) => w.id === widgetId);
        const sourceGrid = page.gridLayout.find((g) => g.i === widgetId);
        if (!source || !sourceGrid) return null;

        const newId = randomId();
        const clonedWidget: DashboardWidget = {
          ...structuredClone(source),
          id: newId,
          settings: {
            ...structuredClone(source.settings ?? {}),
            title:
              typeof source.settings?.title === "string"
                ? `${source.settings.title} (Copy)`
                : undefined,
          },
        };
        const clonedGrid: GridLayoutItem = {
          ...sourceGrid,
          i: newId,
          x: (page.gridLayout.length * sourceGrid.w) % 12,
          y: Infinity,
        };

        return withActivePage(state, (p) => ({
          ...p,
          widgets: [...p.widgets, clonedWidget],
          gridLayout: [...p.gridLayout, clonedGrid],
        }));
      }),
  };
});
