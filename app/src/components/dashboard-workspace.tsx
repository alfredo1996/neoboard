"use client";

import { touchPage } from "@/lib/dashboard/page-mount-cache";
import { effectiveCanWrite } from "@/lib/auth/can-write";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import {
  useDashboard,
  useUpdateDashboard,
  ownSavedVersions,
} from "@/hooks/use-dashboards";
import { getShownWidgetQueryData } from "@/hooks/use-widget-query";
import { PREVIEW_ROW_LIMIT } from "@/components/widget-editor/use-auto-preview";
import { useConnections } from "@/hooks/use-connections";
import { useWidgetTemplates } from "@/hooks/use-widget-templates";
import { useNavigationGuard } from "@/components/navigation-guard";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import {
  useParameterStore,
  type ParameterEntry,
} from "@/stores/parameter-store";
import { useDashboardStore } from "@/stores/dashboard-store";
import { buildParameterSourceMap } from "@/lib/parameter/collect-parameter-names";
import { HeaderFilters } from "@/components/header-filters";
import {
  scrollAndHighlight,
  scrollToWidgetWhenReady,
} from "@/lib/widget/scroll-to-widget";
import {
  parseUrlParams,
  buildParamsUrl,
  extractSyncParams,
} from "@/lib/shared/url-params";
import { useCascadingClear } from "@/components/parameters/use-cascading-clear";
import {
  extractParamDefaults,
  expandParamDefaults,
  extractOptionalNames,
  extractOptionalEmpties,
} from "@/lib/parameter/apply-param-defaults";
import { migrateLayout } from "@/lib/dashboard/migrate-layout";
import {
  getRefetchInterval,
  withRefreshInterval,
} from "@/lib/dashboard/dashboard-settings";
import { FormatLocaleProvider } from "@neoboard/components/format-locale";
import { classifySaveError } from "@/lib/dashboard/save-error";
import { DashboardContainer } from "@/components/dashboard-container";
import { DashboardErrorBoundary } from "@/components/dashboard-error-boundary";
import { DashboardViewToolbar } from "@/components/dashboard-view-toolbar";
import { DashboardEditToolbar } from "@/components/dashboard-edit-toolbar";
import { PageTabs } from "@/components/page-tabs";
import { FilterBar } from "@/components/filter-bar";
import { PinnedBlock } from "@/components/pinned-block";
import { WidgetEditorModal } from "@/components/widget-editor-modal";
import { SaveTemplateDialog } from "@/components/save-template-dialog";
import type {
  DashboardSettings,
  DashboardWidget,
  GridLayoutItem,
  WidgetTemplate,
} from "@/lib/db/schema";
import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  focusedMenuTrigger,
  Skeleton,
  useToast,
} from "@neoboard/components";

interface DashboardWorkspaceProps {
  id: string;
  /** Driven by the URL segment: /[id] is view, /[id]/edit is edit. */
  editMode: boolean;
  children?: React.ReactNode;
}

/** An empty page's call to action: add here, or open the editor if allowed. */
function emptyPageAction(
  editMode: boolean,
  canEdit: boolean,
  onAdd: () => void,
  onEdit: () => void,
): React.ReactNode {
  if (editMode) {
    return (
      <Button variant="secondary" onClick={onAdd}>
        <Plus className="mr-2 h-4 w-4" />
        Add Widget
      </Button>
    );
  }
  if (!canEdit) return undefined;
  return (
    <Button variant="secondary" onClick={onEdit}>
      <Pencil className="mr-2 h-4 w-4" />
      Add widgets in the editor
    </Button>
  );
}

/**
 * The whole dashboard UI — both modes — rendered from `[id]/layout.tsx`.
 *
 * View and edit stay two URLs, but they are no longer two page trees. Next
 * preserves a layout across navigation into a child segment, and `edit` is a
 * child of `[id]`, so ⌘E re-renders only the (empty) page slot: the same DOM
 * nodes, chart instances and in-flight queries survive. Nothing unmounts, so
 * the document never collapses and the browser never clamps the scroll offset
 * (#1370), and the active page index — owned by `dashboard-store` — is not
 * re-initialised on the way back out (#1371).
 *
 * `editable` is a plain prop all the way down to `card-container`, so flipping
 * the mode re-renders but never remounts or re-queries.
 */
export function DashboardWorkspace({
  id,
  editMode,
  children,
}: Readonly<DashboardWorkspaceProps>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // ── Parameter store lifecycle ───────────────────────────────────────
  const saveToDashboard = useParameterStore((s) => s.saveToDashboard);
  const restoreFromDashboard = useParameterStore((s) => s.restoreFromDashboard);
  const prevDashboardId = useRef<string | null>(null);

  useEffect(() => {
    if (prevDashboardId.current && prevDashboardId.current !== id) {
      saveToDashboard(prevDashboardId.current);
    }
    prevDashboardId.current = id;
    restoreFromDashboard(id);
    return () => {
      saveToDashboard(id);
    };
  }, [id, saveToDashboard, restoreFromDashboard]);

  // `?page=` is honoured once, on first load, so existing /[id]/edit?page=N
  // links keep working. After that the store owns the index — this rebuild
  // drops `page` from the query string, so re-reading it would reset the page.
  const [initialPage] = useState(() => {
    const raw = searchParams.get("page");
    const parsed = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });

  // ── Data ────────────────────────────────────────────────────────────
  const { data: dashboard, isLoading, isFetching } = useDashboard(id);
  const updateDashboard = useUpdateDashboard();
  // The editor's data is dead weight in view mode (#913).
  const { data: connections, isFetchedAfterMount: connectionsAnswered } =
    useConnections({ enabled: editMode });
  const { data: allTemplates, isFetchedAfterMount: templatesAnswered } =
    useWidgetTemplates(undefined, {
      enabled: editMode,
    });
  const { data: session, status: sessionStatus } = useSession();
  const systemRole = session?.user?.role ?? "creator";
  // Expand sends query text, which the server refuses a reader (#1794).
  // Unknown until the session loads, so it does not flash on.
  const mayRunText = !!session?.user && systemRole !== "reader";
  const isAdmin = systemRole === "admin";

  const layout = useDashboardStore((s) => s.layout);
  const activePageIndex = useDashboardStore((s) => s.activePageIndex);
  const setLayout = useDashboardStore((s) => s.setLayout);
  const setActivePage = useDashboardStore((s) => s.setActivePage);
  const addPage = useDashboardStore((s) => s.addPage);
  const removePage = useDashboardStore((s) => s.removePage);
  const renamePage = useDashboardStore((s) => s.renamePage);
  const reorderPages = useDashboardStore((s) => s.reorderPages);
  const addWidget = useDashboardStore((s) => s.addWidget);
  const removeWidget = useDashboardStore((s) => s.removeWidget);
  const updateWidget = useDashboardStore((s) => s.updateWidget);
  const updateGridLayout = useDashboardStore((s) => s.updateGridLayout);
  const duplicateWidget = useDashboardStore((s) => s.duplicateWidget);
  const markSaved = useDashboardStore((s) => s.markSaved);
  const setLocale = useDashboardStore((s) => s.setLocale);
  const undo = useDashboardStore((s) => s.undo);
  const redo = useDashboardStore((s) => s.redo);
  const clearHistory = useDashboardStore((s) => s.clearHistory);
  const canUndo = useDashboardStore((s) => s.past.length > 0);
  const canRedo = useDashboardStore((s) => s.future.length > 0);
  const { toast, dismiss } = useToast();

  // Load the server layout into the store. Keyed on id:version, NOT on the
  // `dashboard` object identity: useUpdateDashboard invalidates
  // ["dashboards", id] after every save, and re-running this on the resulting
  // refetch is what threw you back to page 1 and clobbered savedLayout/_dirty.
  const loadedStampRef = useRef<string | null>(null);
  const loadedVersionRef = useRef(0);
  const storeDirty = useDashboardStore((s) => s._dirty);
  // The store emptied under us (a Leave from the unsaved-changes guard): load
  // the server copy again, not a savedLayout that may be stale.
  const storeLoaded = useDashboardStore((s) => s.savedLayout !== null);
  // The page the user was on, kept while the store is loaded: reset() zeroes it.
  const lastPageRef = useRef(0);
  useEffect(
    () =>
      useDashboardStore.subscribe((s) => {
        if (s.savedLayout) lastPageRef.current = s.activePageIndex;
      }),
    [],
  );
  useEffect(() => {
    if (!dashboard?.layoutJson) return;
    const reloaded = !storeLoaded && loadedStampRef.current !== null;
    if (!storeLoaded) loadedStampRef.current = null;
    const stamp = `${dashboard.id}:${dashboard.version}`;
    if (loadedStampRef.current === stamp) return;
    const first = loadedStampRef.current === null;
    // A dirty store holds edits that were never saved — another user's version
    // bump must not silently discard them.
    if (!first && useDashboardStore.getState().hasUnsavedChanges()) return;
    // A refetch older than what we already hold (our own save landed first)
    // must not roll the store back.
    if (
      !first &&
      loadedStampRef.current?.startsWith(`${dashboard.id}:`) &&
      dashboard.version < loadedVersionRef.current
    )
      return;
    loadedStampRef.current = stamp;
    loadedVersionRef.current = dashboard.version;
    let page = useDashboardStore.getState().activePageIndex;
    if (reloaded) page = lastPageRef.current;
    else if (first) page = initialPage;
    setLayout(migrateLayout(dashboard.layoutJson), page);
    // `storeDirty`: undoing back to clean applies a bump skipped while dirty.
  }, [dashboard, setLayout, initialPage, storeLoaded, storeDirty]);

  // The version this page last showed (#2790).
  const seenVersionRef = useRef<{ id: string; version: number } | null>(null);

  // Our own save or Public toggle bumps the version; adopt it so the refetch
  // does not reload the store and wipe the undo history (#2353).
  const adoptSavedVersion = useCallback(
    (result: unknown) => {
      const version = (result as { version?: unknown } | undefined)?.version;
      if (typeof version !== "number") return;
      // Only the very next version: a larger jump means someone else saved a
      // layout this editor never loaded, and the refetch must bring it in.
      if (version !== loadedVersionRef.current + 1) return;
      loadedStampRef.current = `${id}:${version}`;
      loadedVersionRef.current = version;
    },
    [id],
  );

  // View mode renders the server's layout, edit mode the store's working copy.
  // While the store is clean these are the same object (migrateLayout returns a
  // v2 layout verbatim), so switching source across the toggle remounts
  // nothing; when it is dirty, unsaved edits stay confined to edit mode.
  const serverLayout = useMemo(
    () => (dashboard ? migrateLayout(dashboard.layoutJson) : null),
    [dashboard],
  );

  // Parameters whose widget opted in to URL sync — the only ones allowed in
  // the address bar. `null` until the layout loads, because we can't tell yet.
  const syncParams = useMemo(
    () => (serverLayout ? extractSyncParams(serverLayout) : null),
    [serverLayout],
  );

  // URL parameter deep-linking, applied once. It waits for the layout because
  // each value is restored under its widget's type (#2097); as text, a list
  // came back as one "a,b" value. Declared before the defaults effect, which
  // fires in the same commit, so the URL still wins.
  const initialUrlParamsApplied = useRef(false);
  useEffect(() => {
    if (!serverLayout || initialUrlParamsApplied.current) return;
    initialUrlParamsApplied.current = true;
    const store = useParameterStore.getState();
    for (const seed of parseUrlParams(searchParams, serverLayout)) {
      if (seed.value === undefined) {
        store.clearParameter(seed.name);
        continue;
      }
      store.setParameter(
        seed.name,
        seed.value,
        "URL",
        seed.name,
        seed.type,
        "url",
        seed.widgetId,
      );
    }
  }, [searchParams, serverLayout]);

  // The configured defaults live in the store so "Clear all" (the bar's and the
  // header's) restores them instead of dropping to "Any" (#1851). Runs on every
  // layout change, before the seeding effect above, so a saved edit counts.
  useEffect(() => {
    if (!serverLayout) return;
    useParameterStore
      .getState()
      .setDefaultSeeds(expandParamDefaults(extractParamDefaults(serverLayout)));
  }, [serverLayout]);

  // Widget "Default value" settings, applied once per dashboard (#1421).
  //
  // `extractParamDefaults` was written, tested, and never called — so the
  // editor's Default value field wrote into the saved layout and was read only
  // by its own unit test. The seeded Chart Playground carries 21 defaults and
  // showed "Waiting for parameters…" on every chart until each knob was set by
  // hand.
  //
  // Only fills parameters that are not already set, which is what gives the
  // precedence `URL > restored session > default` without any ordering
  // machinery: the restore and URL effects above both run before this one, so
  // whatever they put in the store is already there by the time this can run.
  // The ref guard is what stops a cleared parameter snapping back —
  // without it, clearing a knob would be impossible.
  const defaultsAppliedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!serverLayout || defaultsAppliedFor.current === id) return;
    defaultsAppliedFor.current = id;

    useParameterStore.getState().seedDefaults();
  }, [id, serverLayout]);

  // Seeded from the URL we arrived on, so the first sync is a no-op unless it
  // actually has something to strip.
  const lastSyncedUrlRef = useRef<string | null>(null);
  lastSyncedUrlRef.current ??= `${pathname}${typeof window === "undefined" ? "" : window.location.search}`;

  // Sync parameter store changes → URL (shallow replace, no navigation).
  // Declared after the inbound URL effect, so its first run already sees the
  // values that link brought in (#1370 moved this body out of [id]/page.tsx).
  useEffect(() => {
    if (!syncParams) return;
    const syncUrl = (state: { parameters: Record<string, ParameterEntry> }) => {
      // A default stays out of the link: put there, it comes back as a value
      // someone set, a chip, and no longer follows the configured default.
      const set = Object.fromEntries(
        Object.entries(state.parameters).filter(
          ([, e]) => e.sourceType !== "default",
        ),
      );
      const next = buildParamsUrl(pathname, set, syncParams);
      // Only navigate when the URL actually changes. Compared against what we
      // last wrote, NOT window.location: a mocked router never updates the
      // location, so reading it would make "clearing every parameter drops the
      // query string" silently untestable. Without the guard at all, the
      // initial strip replaces the URL we are already on — indistinguishable
      // from a redirect, which made the reader test unfalsifiable.
      if (next === lastSyncedUrlRef.current) return;
      lastSyncedUrlRef.current = next;
      router.replace(next, { scroll: false });
    };
    // Run once up front so a param that never opted in is stripped from an
    // inbound URL, not merely omitted from later updates.
    syncUrl(useParameterStore.getState());
    return useParameterStore.subscribe(syncUrl);
  }, [pathname, router, syncParams]);
  const activeLayout = editMode ? layout : (serverLayout ?? layout);
  // Declared after the URL and default effects: what they load clears nothing.
  useCascadingClear(activeLayout, serverLayout !== null);
  // Which selectors say "Empty means no filter" (#2628) follows what the bar's
  // chips are drawn from, the edit draft included, so a switch turned on in
  // the editor counts at once and the gate and the chip never disagree. The
  // defaults above stay on the saved layout.
  useEffect(() => {
    const next = extractOptionalNames(activeLayout);
    const store = useParameterStore.getState();
    const same =
      next.size === store.optionalNames.size &&
      [...next].every(([name, word]) => store.optionalNames.get(name) === word);
    if (!same) store.setOptionalNames(next);
    const empties = extractOptionalEmpties(activeLayout);
    const sameEmpties =
      empties.size === store.optionalEmpties.size &&
      [...empties].every(
        ([name, v]) =>
          JSON.stringify(store.optionalEmpties.get(name)) === JSON.stringify(v),
      );
    if (!sameEmpties) store.setOptionalEmpties(empties);
  }, [activeLayout]);
  const safeIndex = Math.max(
    0,
    Math.min(activePageIndex, activeLayout.pages.length - 1),
  );

  // ── Parameters ──────────────────────────────────────────────────────
  const parameterSourceMap = useMemo(
    () => buildParameterSourceMap(activeLayout),
    [activeLayout],
  );

  // ── Pages ───────────────────────────────────────────────────────────
  // Mounted page ids, least recently visited first, capped (#1475). Ids, not
  // indices: deleting or reordering a page shifts indices. Form pages are exempt.
  const [visitedPages, setVisitedPages] = useState<string[]>([]);
  const layoutRef = useRef(activeLayout);
  useEffect(() => {
    layoutRef.current = activeLayout;
  }, [activeLayout]);

  // The resolved active page, wherever it came from (tab, ?page=, reload,
  // addPage, reorder), is the most recent one.
  const activePageId = activeLayout.pages[safeIndex]?.id;
  useEffect(() => {
    if (!activePageId) return;
    const pages = layoutRef.current.pages;
    setVisitedPages((prev) =>
      touchPage(
        prev.filter((id) => pages.some((p) => p.id === id)),
        activePageId,
        (id) =>
          pages
            .find((p) => p.id === id)
            ?.widgets.some((w) => w.chartType === "form") ?? false,
      ),
    );
  }, [activePageId]);

  // A page switch starts the new page at the top (#2623). The pages share one
  // scroll container (the shell's <main>), so scrollIntoView on our root moves
  // whichever ancestor scrolls. Skipped: the mount commit, and a switch that
  // asks for a widget, which scrolls there itself.
  // ponytail: on a cold load the page id also changes when the data lands, so
  // this runs then too. <main> is at the top at that point and browsers do not
  // restore an inner scroller, so nothing a reader sees moves. Gate on the
  // load if <main> ever gets scroll restoration.
  const rootRef = useRef<HTMLDivElement>(null);
  const prevActivePageId = useRef(activePageId);
  const widgetTargetRef = useRef(false);
  useEffect(() => {
    if (prevActivePageId.current === activePageId) return;
    prevActivePageId.current = activePageId;
    if (widgetTargetRef.current) {
      widgetTargetRef.current = false;
      return;
    }
    rootRef.current?.scrollIntoView({ block: "start" });
  }, [activePageId]);

  const handleNavigateToPage = useCallback(
    (pageId: string, scrollToWidgetId?: string) => {
      const index = activeLayout.pages.findIndex((p) => p.id === pageId);
      if (index >= 0) {
        // Only a real switch reaches the effect above to consume the flag.
        widgetTargetRef.current = !!scrollToWidgetId && index !== safeIndex;
        setActivePage(index);
        if (scrollToWidgetId) {
          scrollToWidgetWhenReady(scrollToWidgetId);
        }
      }
    },
    [activeLayout, setActivePage, safeIndex],
  );

  // The header Filters button (#2297): a row jumps to the selector, across pages.
  const jumpToFilter = useCallback(
    (pageId: string | undefined, widgetId: string) => {
      if (pageId) handleNavigateToPage(pageId, widgetId);
      else scrollAndHighlight(widgetId);
    },
    [handleNavigateToPage],
  );
  const filtersButton = (
    <HeaderFilters
      parameterSourceMap={parameterSourceMap}
      onJump={jumpToFilter}
      compact={editMode}
    />
  );

  // ── Auto-refresh (view mode) ────────────────────────────────────────
  // Local override, keyed by dashboard id so navigating elsewhere resets it.
  const [localSettings, setLocalSettings] = useState<{
    dashboardId: string;
    settings: DashboardSettings;
  } | null>(null);
  const activeLocalSettings =
    localSettings?.dashboardId === id ? localSettings.settings : null;
  // The local choice overrides only the refresh fields: the rest, the locale
  // included, is the server's, so a save from edit mode shows at once (#2483).
  const serverSettings = serverLayout?.settings;
  const autoRefreshSettings = useMemo((): DashboardSettings => {
    if (!activeLocalSettings) return serverSettings ?? {};
    return {
      ...serverSettings,
      autoRefresh: activeLocalSettings.autoRefresh,
      refreshIntervalSeconds: activeLocalSettings.refreshIntervalSeconds,
    };
  }, [activeLocalSettings, serverSettings]);
  const viewRefetchInterval = getRefetchInterval(autoRefreshSettings);

  // Promise queue to serialize persist writes and prevent out-of-order saves
  const persistQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  // Track the in-flight save-failure toast so we can dismiss it on next success
  const saveErrorToastIdRef = useRef<string | null>(null);

  const applyInterval = useCallback(
    (seconds: number | "off") => {
      const newSettings = withRefreshInterval(autoRefreshSettings, seconds);
      setLocalSettings({ dashboardId: id, settings: newSettings });
      if (serverLayout) {
        const payload = {
          id,
          layoutJson: { ...serverLayout, settings: newSettings },
        };
        persistQueueRef.current = persistQueueRef.current
          .catch(() => undefined)
          .then(async () => {
            await updateDashboard.mutateAsync(payload);
            if (saveErrorToastIdRef.current) {
              dismiss(saveErrorToastIdRef.current);
              saveErrorToastIdRef.current = null;
            }
          })
          .catch((err: unknown) => {
            console.error(
              "[auto-save] Failed to persist dashboard settings:",
              err,
            );
            const t = toast({
              ...classifySaveError(err),
              variant: "destructive",
              duration: Infinity,
            });
            saveErrorToastIdRef.current = t.id;
          });
      }
    },
    [id, serverLayout, autoRefreshSettings, updateDashboard, toast, dismiss],
  );

  // ── Another user saved while we're viewing ──────────────────────────
  // The page renders the new version as it arrives, so this only says why it
  // changed. A fresh load has seen nothing, and says nothing (#2790).
  const dashboardVersion = dashboard?.version;
  const dashboardUpdatedBy = dashboard?.updatedByName;

  useEffect(() => {
    if (dashboardVersion === undefined) return;
    const seen = seenVersionRef.current;
    seenVersionRef.current = { id, version: dashboardVersion };
    // Edit mode has the optimistic lock for this.
    if (editMode || seen?.id !== id || dashboardVersion <= seen.version) return;
    if (dashboardVersion <= (ownSavedVersions.get(id) ?? 0)) return;
    toast({
      title: `Dashboard updated by ${dashboardUpdatedBy ?? "someone"}`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dashboardUpdatedBy, id, toast: only a new version fires this. The name arrives with it, the layout keys the workspace by id, and toast never changes
  }, [dashboardVersion, editMode]);

  // ── Editor (edit mode) ──────────────────────────────────────────────
  const queryClient = useQueryClient();
  const templateIdParam = searchParams.get("templateId") ?? undefined;
  const [editorOpen, setEditorOpen] = useState(!!templateIdParam);
  const [editorMode, setEditorMode] = useState<"add" | "edit">("add");
  const [editingWidget, setEditingWidget] = useState<
    DashboardWidget | undefined
  >();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [templateWidget, setTemplateWidget] = useState<
    DashboardWidget | undefined
  >();
  const [pendingTemplateId, setPendingTemplateId] = useState<
    string | undefined
  >(templateIdParam);
  const [cachedPreviewData, setCachedPreviewData] = useState<
    { data: unknown; resultId: string } | undefined
  >();
  // Neither the editor nor Save as template has a Trigger: both hand focus
  // back to what opened the editor (#2146).
  const [editorOpener, setEditorOpener] = useState<HTMLElement | null>(null);
  const focusEditorOpener = () => editorOpener?.focus();

  // The ?templateId= template is applied once, over whatever the editor holds,
  // so the editor opens only when both lists have data or have answered since
  // this mount. Not isFetched, true while a cached failure is being retried,
  // nor isLoading, which a later refetch of a failed list raises again.
  const awaitingTemplate =
    !!pendingTemplateId &&
    editorMode === "add" &&
    !(
      (connections !== undefined || connectionsAnswered) &&
      (allTemplates !== undefined || templatesAnswered)
    );

  const templateMap = useMemo<Record<string, WidgetTemplate>>(
    () => Object.fromEntries((allTemplates ?? []).map((t) => [t.id, t])),
    [allTemplates],
  );

  const handleSyncWidget = useCallback(
    (widget: DashboardWidget) => {
      const tmpl = widget.templateId
        ? templateMap[widget.templateId]
        : undefined;
      if (!tmpl) return; // template deleted — "Detach" will clean up
      updateWidget(widget.id, {
        ...widget,
        chartType: tmpl.chartType,
        query: tmpl.query ?? "",
        settings: {
          ...widget.settings,
          ...(tmpl.settings ?? undefined),
          // Default and an empty description store nothing, so the spread
          // would leave the widget's old ones in place (#2394).
          cardBackground: tmpl.settings?.cardBackground,
          description: tmpl.settings?.description,
          // Never overwrite the widget's connection
          connectionId: widget.settings?.connectionId,
        },
        // Fetched as JSON, so updatedAt is an ISO string, not a Date (#2084).
        templateSyncedAt: new Date(tmpl.updatedAt ?? Date.now()).toISOString(),
      });
    },
    [templateMap, updateWidget],
  );

  const handleDetachWidget = useCallback(
    (widgetId: string) => {
      const page = layout.pages.find((p) =>
        p.widgets.some((w) => w.id === widgetId),
      );
      const widget = page?.widgets.find((w) => w.id === widgetId);
      if (!widget) return;
      updateWidget(widgetId, {
        ...widget,
        templateId: undefined,
        templateSyncedAt: undefined,
      });
    },
    [layout.pages, updateWidget],
  );

  const openAddWidget = useCallback(() => {
    // A button, or whatever had focus when the shortcut was pressed.
    setEditorOpener(document.activeElement as HTMLElement | null);
    setEditorMode("add");
    setEditingWidget(undefined);
    setEditorOpen(true);
  }, []);

  const openEditWidget = useCallback(
    (widget: DashboardWidget) => {
      // Show the card's current result instantly. With none, the editor's
      // auto-preview runs the query instead. The card's result is uncapped,
      // and the editor skips its capped run when handed one, so cut it to the
      // preview's row limit (#1043).
      const shown = getShownWidgetQueryData(
        queryClient,
        widget,
        useParameterStore.getState().parameters,
      );
      setCachedPreviewData(
        shown && Array.isArray(shown.data)
          ? { ...shown, data: shown.data.slice(0, PREVIEW_ROW_LIMIT) }
          : shown,
      );
      setEditorOpener(focusedMenuTrigger());
      setEditorMode("edit");
      setEditingWidget(widget);
      setEditorOpen(true);
    },
    [queryClient],
  );

  const handleSave = useCallback(async () => {
    setSaveError(null);
    try {
      // Sanitize: replace any y: Infinity from pending widget additions.
      // react-grid-layout compacts these asynchronously, but if save fires
      // before compaction completes the Infinity value gets persisted and
      // all widgets collapse into a single vertical column on reload.
      const sanitizedLayout = {
        ...layout,
        pages: layout.pages.map((page) => {
          const hasInfinity = page.gridLayout.some(
            (g) => !Number.isFinite(g.y),
          );
          if (!hasInfinity) return page;
          const maxY = page.gridLayout.reduce(
            (m, g) => (Number.isFinite(g.y) ? Math.max(m, g.y + g.h) : m),
            0,
          );
          let nextY = maxY;
          return {
            ...page,
            gridLayout: page.gridLayout.map((g) => {
              if (Number.isFinite(g.y)) return g;
              const placed = { ...g, y: nextY };
              nextY += g.h;
              return placed;
            }),
          };
        }),
      };
      const saved: unknown = await updateDashboard.mutateAsync({
        id,
        layoutJson: sanitizedLayout,
        expectedVersion: dashboard?.version,
      });
      adoptSavedVersion(saved);
      markSaved(layout);
      // Explicit Save (button / Cmd+S) gets explicit confirmation (#1046);
      // the failure path already has its own sticky error toast (#836).
      toast({ title: "Dashboard saved" });
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Failed to save dashboard",
      );
    }
  }, [
    id,
    layout,
    updateDashboard,
    markSaved,
    adoptSavedVersion,
    dashboard,
    toast,
  ]);

  const handleEditorSave = useCallback(
    (widget: DashboardWidget) => {
      if (editorMode === "add") {
        const activePage = layout.pages[safeIndex] ?? layout.pages[0];
        const gridItem: GridLayoutItem = {
          i: widget.id,
          x: (activePage.gridLayout.length * 4) % 12,
          y: Infinity,
          w: 4,
          h: 3,
        };
        addWidget(widget, gridItem);
      } else {
        updateWidget(widget.id, widget);
      }
      // No invalidation: widget query keys are content-addressed, so a saved
      // change to what runs (connection, database, query, params, cache TTL)
      // gets a new key and the card fetches it; an unchanged query has nothing
      // new to fetch (#1809).
    },
    [editorMode, layout, safeIndex, addWidget, updateWidget],
  );

  // ── Navigation ──────────────────────────────────────────────────────
  const requestNavigation = useNavigationGuard();

  const [isPending, startTransition] = useTransition();

  const hasWrite = effectiveCanWrite(systemRole, session?.user?.canWrite);
  const canEdit =
    hasWrite &&
    (dashboard?.role === "owner" ||
      dashboard?.role === "editor" ||
      dashboard?.role === "admin");
  // Graph Expand is offered where the server accepts it: an editor, or a
  // connection this user can use directly (#1828), and never a reader.
  const unusableConnections = dashboard?.unusableConnectionIds;
  const canExpandGraph = useCallback(
    (connectionId: string) =>
      mayRunText && (canEdit || !unusableConnections?.includes(connectionId)),
    [mayRunText, canEdit, unusableConnections],
  );

  const leaveEditMode = useCallback(() => {
    // Route through the unsaved-changes guard (same as the Back button).
    // Deliberately no `?page=`: the store carries the active page across the
    // toggle now (#1371), and appending it would change the view URL that
    // ~8 E2E specs match with /\/[\w-]+$/.
    if (requestNavigation(`/${id}`)) router.push(`/${id}`, { scroll: false });
  }, [id, requestNavigation, router]);

  const enterEditMode = useCallback(() => {
    router.push(`/${id}/edit?page=${safeIndex}`, { scroll: false });
  }, [id, safeIndex, router]);

  // Send anyone who cannot edit back to the view (#2313) — but only once the
  // dashboard and the session have loaded, so a pending owner is not bounced,
  // and only on entry: a revocation mid-edit must not drop unsaved work past
  // the unsaved-changes guard; the save returns 403 instead.
  const settled = !!dashboard && sessionStatus !== "loading";
  const entryChecked = useRef(false);
  useEffect(() => {
    if (!editMode) {
      entryChecked.current = false;
      return;
    }
    if (!settled || entryChecked.current) return;
    entryChecked.current = true;
    if (!canEdit) router.replace(`/${id}`, { scroll: false });
  }, [editMode, settled, canEdit, id, router]);

  // Nor does the editor: left open (Back, then Leave), it would be there again
  // on the next Edit (#2790).
  if (!editMode && editorOpen) setEditorOpen(false);

  // The history lives for one edit session: the workspace stays mounted
  // across the edit/view toggle, so empty it when edit mode ends (#2353).
  useEffect(() => {
    if (!editMode) clearHistory();
  }, [editMode, clearHistory]);

  // Not under the widget editor (it has its own), nor mid-save, nor from a
  // dialog: the text-field cases the hook already skips (#2353).
  const historyOff = !editMode || editorOpen || updateDashboard.isPending;
  const stepHistory = (step: () => void) => () => {
    if (document.activeElement?.closest('[role="dialog"],[role="alertdialog"]'))
      return;
    step();
  };

  useKeyboardShortcuts([
    { shortcut: "Cmd+Z", handler: stepHistory(undo), disabled: historyOff },
    {
      shortcut: "Cmd+Shift+Z",
      handler: stepHistory(redo),
      disabled: historyOff,
    },
    {
      shortcut: "Cmd+E",
      handler: () => {
        // Mid-save it does nothing, like the Cancel button (#2352).
        if (editMode) {
          if (!updateDashboard.isPending) leaveEditMode();
        } else if (dashboard) enterEditMode();
      },
      // Not under the widget editor: leaving edit mode unmounts it and drops
      // its unsaved edits without its question (#2054).
      disabled: (!editMode && !canEdit) || editorOpen,
    },
    {
      shortcut: "Cmd+S",
      handler: () => {
        void handleSave();
      },
      // Under the widget editor it would save without the editor's changes.
      disabled: !editMode || editorOpen,
    },
    {
      shortcut: "Cmd+Shift+N",
      handler: openAddWidget,
      disabled: !editMode || editorOpen,
    },
    // No Escape here: the widget editor handles its own, and asks before
    // dropping unsaved edits (#2054).
  ]);

  // A promise, so the sharing panel can say when it is refused (#2790).
  const togglePublic = (value: boolean) =>
    updateDashboard.mutateAsync(
      { id, isPublic: value },
      { onSuccess: adoptSavedVersion },
    );

  const widgetCount = activeLayout.pages.reduce(
    (n, p) => n + p.widgets.length,
    0,
  );
  // The tabs row is the same in view and edit, so the header is too: it shows
  // with 2+ pages. A one-page dashboard adds its second from an edit action.
  const pageTabs =
    activeLayout.pages.length > 1 ? (
      <PageTabs
        pages={activeLayout.pages}
        activeIndex={safeIndex}
        editable={editMode}
        onSelect={setActivePage}
        onAdd={editMode ? addPage : undefined}
        onRemove={editMode ? removePage : undefined}
        onRename={editMode ? renamePage : undefined}
        onReorder={editMode ? reorderPages : undefined}
      />
    ) : undefined;

  // ── Render ──────────────────────────────────────────────────────────
  if (isLoading) {
    return (
      // On the ground from the first paint, so the page doesn't flash to it.
      <div className="flex-1 bg-page-ground">
        <div className="space-y-4 px-4 py-6 md:px-7">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-96" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 mt-6">
            <Skeleton className="h-[200px]" />
            <Skeleton className="h-[200px]" />
            <Skeleton className="h-[200px]" />
          </div>
        </div>
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="px-4 py-6 md:px-7">
        <EmptyState
          title="Dashboard not found"
          description="The dashboard you're looking for doesn't exist or you don't have access."
          action={
            <Button onClick={() => router.push("/")}>
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Dashboards
            </Button>
          }
        />
      </div>
    );
  }

  // The edit layout's locale while editing, so the cards (and the widget
  // editor's preview) change as the author picks; the server's otherwise.
  const locale = editMode
    ? layout.settings?.locale
    : autoRefreshSettings.locale;

  return (
    <FormatLocaleProvider locale={locale}>
      <div
        ref={rootRef}
        className="flex min-h-full flex-col"
        data-testid="dashboard-root"
      >
        {editMode ? (
          <DashboardEditToolbar
            locale={layout.settings?.locale}
            onLocaleChange={setLocale}
            dashboardId={id}
            name={dashboard.name}
            updatedAt={dashboard.updatedAt}
            updatedByName={dashboard.updatedByName}
            widgetCount={widgetCount}
            filters={filtersButton}
            onAddPage={activeLayout.pages.length < 2 ? addPage : undefined}
            isAdmin={isAdmin}
            isPublic={dashboard.isPublic ?? false}
            onTogglePublic={togglePublic}
            isSaving={updateDashboard.isPending}
            onAddWidget={openAddWidget}
            onSave={handleSave}
            onUndo={undo}
            onRedo={redo}
            canUndo={canUndo}
            canRedo={canRedo}
            onCancel={leaveEditMode}
            onDashboards={() => {
              if (requestNavigation("/")) router.push("/");
            }}
            onLeave={leaveEditMode}
          />
        ) : (
          <DashboardViewToolbar
            name={dashboard.name}
            updatedAt={dashboard.updatedAt}
            updatedByName={dashboard.updatedByName}
            widgetCount={widgetCount}
            isPublic={dashboard.isPublic ?? false}
            filters={filtersButton}
            dashboardId={id}
            isAdmin={isAdmin}
            onTogglePublic={togglePublic}
            canEdit={canEdit}
            isFetching={isFetching}
            refetchInterval={viewRefetchInterval}
            onApplyInterval={applyInterval}
            isEnteringEdit={isPending}
            onDashboards={() => router.push("/")}
            onEdit={() => startTransition(enterEditMode)}
          />
        )}

        {editMode && saveError && (
          <div className="px-4 pt-2 md:px-7">
            <Alert variant="destructive">
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          </div>
        )}

        {editMode && (
          <>
            <WidgetEditorModal
              open={editorOpen && !awaitingTemplate}
              onOpenChange={(open) => {
                setEditorOpen(open);
                if (!open && pendingTemplateId) {
                  setPendingTemplateId(undefined);
                  // Clean up the templateId search param from the URL
                  router.replace(`/${id}/edit`, { scroll: false });
                }
              }}
              mode={editorMode}
              widget={editingWidget}
              connections={connections ?? []}
              onSave={handleEditorSave}
              layout={layout}
              initialTemplate={
                pendingTemplateId ? templateMap[pendingTemplateId] : undefined
              }
              initialPreviewData={
                editorMode === "edit" ? cachedPreviewData : undefined
              }
              canWrite={hasWrite}
              // #913: opens SaveTemplateDialog from the modal footer.
              onSaveAsTemplate={(w) => setTemplateWidget(w)}
              onCloseAutoFocus={focusEditorOpener}
            />

            {templateWidget &&
              (() => {
                const conn = (connections ?? []).find(
                  (c) => c.id === templateWidget.connectionId,
                );
                // Content-only widgets (markdown, iframe) have no connection,
                // so the template has no connector type (#1900). It used to be
                // given a hardcoded one purely so this dialog would open, which
                // then offered the template back on that one connector only.
                const connectorType = conn?.type;
                return (
                  <SaveTemplateDialog
                    open={true}
                    onOpenChange={(open) => {
                      if (!open) setTemplateWidget(undefined);
                    }}
                    widget={templateWidget}
                    connectorType={connectorType}
                    // Its own opener left with the editor.
                    onCloseAutoFocus={focusEditorOpener}
                  />
                );
              })()}
          </>
        )}

        <PinnedBlock>
          {pageTabs}
          <FilterBar
            parameterSourceMap={parameterSourceMap}
            onJump={jumpToFilter}
          />
        </PinnedBlock>

        <DashboardErrorBoundary>
          {/* The ground behind the panels, full-bleed under the tabs (#2219). */}
          <div className="flex-1 bg-page-ground" data-testid="dashboard-ground">
            <div className="relative w-full px-4 py-6 md:px-7">
              {activeLayout.pages.map((page, index) => {
                const isActive = index === safeIndex;
                if (page.widgets.length === 0 && isActive) {
                  return (
                    <EmptyState
                      key={page.id}
                      title="No widgets yet"
                      description={
                        editMode
                          ? 'Click "Add Widget" to get started.'
                          : "This page has no widgets."
                      }
                      action={emptyPageAction(
                        editMode,
                        canEdit,
                        openAddWidget,
                        enterEditMode,
                      )}
                    />
                  );
                }
                if (page.widgets.length === 0) return null;
                if (!isActive && !visitedPages.includes(page.id)) return null;
                return (
                  <div
                    key={page.id}
                    className={isActive ? undefined : "hidden"}
                    aria-hidden={!isActive}
                  >
                    <DashboardContainer
                      page={page}
                      editable={editMode}
                      // Only the visible page polls. Visited pages stay mounted so
                      // tab switches are instant and don't re-query — but keeping
                      // them *polling* made query load scale with browsing history
                      // instead of with what is on screen: 4.81x the /api/query
                      // volume for the same 18 visible widgets after touring six
                      // pages, all of it refresh-tier work against the customer's
                      // database for nobody's benefit (#1419).
                      refetchInterval={
                        editMode || !isActive ? false : viewRefetchInterval
                      }
                      actions={
                        editMode
                          ? {
                              onRemoveWidget: removeWidget,
                              onEditWidget: openEditWidget,
                              onDuplicateWidget: duplicateWidget,
                              onLayoutChange: isActive
                                ? updateGridLayout
                                : undefined,
                              onWidgetSettingsChange: (widgetId, settings) => {
                                const target = page.widgets.find(
                                  (w) => w.id === widgetId,
                                );
                                if (target)
                                  updateWidget(widgetId, {
                                    ...target,
                                    settings,
                                  });
                              },
                              onNavigateToPage: handleNavigateToPage,
                              onSyncWidget: handleSyncWidget,
                              onDetachWidget: handleDetachWidget,
                            }
                          : { onNavigateToPage: handleNavigateToPage }
                      }
                      templateMap={editMode ? templateMap : undefined}
                      parameterSourceMap={parameterSourceMap}
                      connectorCapabilities={dashboard?.connectorCapabilities}
                      connectionNames={dashboard?.connectionNames}
                      canExpandGraph={canExpandGraph}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </DashboardErrorBoundary>

        {children}
      </div>
    </FormatLocaleProvider>
  );
}
