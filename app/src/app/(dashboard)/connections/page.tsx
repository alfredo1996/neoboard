"use client";

import { DOCS_LINKS } from "@/lib/docs-links";
import { returnFocus } from "@/lib/return-focus";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useSession } from "next-auth/react";
import { canManageConnections, effectiveCanWrite } from "@/lib/auth/can-write";
import {
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import {
  ConnectionDialog,
  type ConnectionDialogTarget,
} from "@/components/connection-dialog";
import { useConnectors } from "@/hooks/use-connectors";
import { connectorLabel } from "@/lib/connector/connector-label";
import {
  useConnections,
  useConnectionUsage,
  useUpdateConnection,
  useDeleteConnection,
  useReassignConnection,
  useTestConnection,
} from "@/hooks/use-connections";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Tag,
  Status,
  type StatusTone,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  focusedMenuTrigger,
  EmptyState,
  LoadingButton,
  LoadingOverlay,
  ConfirmDialog,
  Alert,
  AlertDescription,
  useToast,
  Field,
  controlSizes,
  fieldBaseClasses,
} from "@neoboard/components";
import { pluralWidgets } from "@/lib/widget/plural-widgets";
import { List, ListRow, PageHeader } from "@neoboard/components/kit";
import {
  connectionListMeta,
  connectionStatusView,
  sharedCount,
} from "./connection-list";
import {
  useConnectionStatusStore,
  type ConnectionState,
} from "@/stores/connection-status-store";
import { connectionsToProbe } from "@/lib/connector/connections-to-probe";
import { runWindowed } from "@/lib/connector/run-windowed";
import { ClientQueueTimeoutError, QueueFullError } from "@/lib/api/api-client";
import { withBase } from "@/lib/base-path";

/** How many probes "Test all", or the arrival run, keeps in flight (#1426). */
const TEST_ALL_WINDOW = 3;
/** How old a verdict may grow before the page tests it again (#2168). */
const STALE_AFTER_MS = 5 * 60_000;
// ponytail: checked each minute, so a verdict is re-tested 5 to 6 minutes on.
const RECHECK_MS = 60_000;

export default function ConnectionsPage() {
  const { data: session, status: sessionStatus } = useSession();
  const { toast } = useToast();
  const isAdmin = session?.user?.role === "admin";
  const canWrite = effectiveCanWrite(
    session?.user?.role,
    session?.user?.canWrite,
  );
  // #2328: the server refuses a reader every management call, so offer none.
  const canManageAny = canManageConnections(
    session?.user?.role ?? "creator", // the server's default (session.ts)
  );
  const { data: connections, isLoading } = useConnections();
  // #1899: every connector fact on this page — label, icon, category — is read
  // from the descriptors the server hands over; the create / edit / Duplicate
  // form is generated from them in ConnectionDialog (#1901).
  const connectorsQuery = useConnectors();
  const connectors = connectorsQuery.data;
  /**
   * A stored connection can outlive its connector — an external one that was
   * uninstalled. Known only once the descriptors are in: until then, and when
   * they cannot be loaded, no connection is called uninstalled.
   */
  const isInstalled = (type: string) =>
    connectors === undefined || connectors.some((c) => c.type === type);
  const updateConnection = useUpdateConnection();
  const deleteConnection = useDeleteConnection();
  const testConnection = useTestConnection();

  // What the create / edit / Duplicate dialog is open for; null when closed.
  const [dialogTarget, setDialogTarget] =
    useState<ConnectionDialogTarget | null>(null);
  // #1544: connection status lives in a module-level store, not useState, so
  // it survives the remount a client-side navigation causes: a result the
  // user asked for is still there when they come back.
  const statuses = useConnectionStatusStore((s) => s.statuses);
  const statusErrors = useConnectionStatusStore((s) => s.errors);
  const setStatus = useConnectionStatusStore((s) => s.setStatus);
  // #1426: progress of a running "Test all" or arrival run; null when none is.
  // In the store: a remount mid-run must still see it (#2168).
  const testAll = useConnectionStatusStore((s) => s.run);
  const setRun = useConnectionStatusStore((s) => s.setRun);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  // What opened Delete (#2086) or the connection dialog (#2146): neither has a
  // Trigger. Kept after the dialog closes: Radix hands focus back after that.
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Pre-fetch the usage breakdown whenever a delete is pending so the
  // confirm dialog can render the list of affected dashboards + widget
  // count before the user commits. Hook is disabled when deleteTarget is
  // null, so it only fires on the "open delete dialog" transition.
  const deleteUsage = useConnectionUsage(deleteTarget);
  // Reassign dialog state — opened from the delete dialog when the user
  // chooses to migrate widgets instead of deleting them.
  const [reassignTarget, setReassignTarget] = useState<string | null>(null);
  const [reassignChoice, setReassignChoice] = useState<string>("");
  const [reassignError, setReassignError] = useState<string | null>(null);
  const reassignConnection = useReassignConnection();
  const [expandedErrorId, setExpandedErrorId] = useState<string | null>(null);

  /**
   * Probe one connection: a row's Test, "Test all", a connection just created
   * or edited (#1426), or the arrival run and its refresh (#2168).
   *
   * Resolves "busy" when the scheduler turned the probe away (503 queue full
   * or queue timeout). That probe never reached the database, so it is no
   * verdict: the row goes back to what it showed before — "Not checked" if
   * nothing — and never to "Error".
   *
   * `quiet` is a run nobody asked for (#2168): it shows "Checking…" only
   * where nothing is known, so a known badge — a live region — and its error
   * stay put until the new verdict lands (#1544).
   */
  async function probe(
    id: string,
    batch = false,
    quiet = false,
  ): Promise<"done" | "busy"> {
    // Read from the store, not this render's snapshot: "Test all" outlives it.
    const known = useConnectionStatusStore.getState();
    const before = known.getStatus(id);
    const beforeError = known.getError(id);
    const shows = !quiet || before === "unknown";
    if (shows) setStatus(id, "connecting");
    try {
      const result = await testConnection.mutateAsync(
        batch ? { id, batch } : { id },
      );
      setStatus(
        id,
        result.success ? "connected" : "error",
        result.success ? undefined : (result.error ?? undefined),
      );
    } catch (error) {
      if (
        error instanceof QueueFullError ||
        error instanceof ClientQueueTimeoutError
      ) {
        if (!shows) return "busy"; // the row never left what it showed
        // "connecting" is another probe's progress, not something known.
        if (before === "connecting") setStatus(id, "unknown");
        else setStatus(id, before, beforeError, known.testedAt[id]);
        return "busy";
      }
      setStatus(id, "error", "Connection test failed");
    }
    return "done";
  }

  function toastBusy(count: number) {
    toast({
      title: "Server busy",
      // The test did not run: the dashed mark, not the done dot.
      variant: "pending",
      description:
        count === 1
          ? "The test did not run. Try again in a moment."
          : `${count} connections were not tested. Try again in a moment.`,
    });
  }

  async function handleTest(id: string) {
    if ((await probe(id)) === "busy") toastBusy(1);
  }

  // #1545: only what the user may probe — the test route 404s for the rest,
  // which would paint a red Error over a healthy shared connection.
  // #2328: and a reader tests nothing, so the page applies one rule.
  const probeable = (
    canManageAny ? connectionsToProbe(connections ?? [], isAdmin) : []
  ).filter((c) => isInstalled(c.type));

  /**
   * Three at a time, each row updating as its own result lands (#1426).
   * Resolves how many the scheduler turned away.
   */
  async function runTests(
    targets: typeof probeable,
    quiet = false,
  ): Promise<number> {
    const total = targets.length;
    let busy = 0;
    setRun({ done: 0, total });
    await runWindowed(
      targets,
      TEST_ALL_WINDOW,
      async (c) => {
        if ((await probe(c.id, true, quiet)) === "busy") busy++;
      },
      (_c, done) => setRun({ done, total }),
    );
    setRun(null);
    return busy;
  }

  async function handleTestAll() {
    const busy = await runTests(probeable);
    if (busy > 0) toastBusy(busy);
  }

  // #2168: what to test on arrival is known only once the role and the
  // descriptors are; before that an admin's or an uninstalled row is misjudged.
  const autoProbeable =
    connectors && sessionStatus !== "loading" ? probeable : [];
  const autoKey = autoProbeable.map((c) => c.id).join();

  /**
   * #2168 (owner, 2026-10-02): test what this tab never tested, or tested 5
   * minutes ago, while it is visible. Nobody asked for this run, so a busy
   * server goes untoasted: each row keeps what it showed, and is next tried
   * 5 minutes on, like a verdict.
   */
  const autoTest = useEffectEvent(() => {
    if (document.visibilityState !== "visible") return;
    const {
      statuses: live,
      testedAt,
      attemptedAt,
      run,
      noteAttempts,
    } = useConnectionStatusStore.getState();
    // A run, a row's Test or a save's probe is in flight: let it land.
    if (run || autoProbeable.some((c) => live[c.id] === "connecting")) return;
    const cutoff = Date.now() - STALE_AFTER_MS;
    const stale = autoProbeable.filter(
      (c) => Math.max(testedAt[c.id] ?? 0, attemptedAt[c.id] ?? 0) <= cutoff,
    );
    if (stale.length === 0) return;
    noteAttempts(stale.map((c) => c.id));
    void runTests(stale, true);
  });

  useEffect(() => {
    const tick = () => autoTest();
    tick();
    const timer = setInterval(tick, RECHECK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [autoKey]);

  function openDialog(
    target: ConnectionDialogTarget,
    from: HTMLElement | null,
  ) {
    setReturnFocusTo(from);
    setDialogTarget(target);
  }

  /** A save closes the dialog and probes that one connection (#1426). */
  function handleSaved(id: string) {
    toast({
      title:
        dialogTarget?.mode === "edit"
          ? "Connection updated"
          : "Connection created",
    });
    // The empty state and its button leave with the refetch, after the close.
    if (!connections?.length) setReturnFocusTo(headingRef.current);
    setDialogTarget(null);
    void handleTest(id);
  }

  // #1544: an id with no entry is "unknown" — not checked yet. It used to
  // fall through to "disconnected", which asserted every connection was down
  // for a frame on every visit.
  function getConnectionStatus(id: string): ConnectionState {
    return statuses[id] ?? "unknown";
  }

  /** What the delete dialog says about the widgets that use the connection. */
  function deleteDescription(): ReactNode {
    if (deleteUsage.isLoading) {
      return "Checking widgets that use this connection…";
    }
    if (deleteUsage.isError) {
      return "Could not verify widget usage. You may proceed, but some widgets may stop working.";
    }
    const usage = deleteUsage.data;
    const tools = usage?.tools ?? [];
    const toolLine = tools.length > 0 && (
      <p>
        {tools.length === 1 ? "The tool" : "The tools"}{" "}
        <strong>{tools.join(", ")}</strong>{" "}
        {tools.length === 1 ? "runs" : "run"} on it and{" "}
        {tools.length === 1 ? "is" : "are"} deleted with it.
      </p>
    );
    if (!usage?.widgetCount) {
      if (toolLine) return <div className="space-y-3">{toolLine}</div>;
      return "This connection is not used by any widget. It will be permanently deleted.";
    }
    return (
      <div className="space-y-3">
        {toolLine}
        <p>
          <strong>
            {usage.widgetCount} widget
            {usage.widgetCount === 1 ? "" : "s"}
          </strong>{" "}
          on{" "}
          <strong>
            {usage.dashboards.length} dashboard
            {usage.dashboards.length === 1 ? "" : "s"}
          </strong>{" "}
          {usage.widgetCount === 1 ? "uses" : "use"} it and will stop loading:
        </p>
        <ul className="list-disc pl-5 space-y-1 max-h-40 overflow-y-auto">
          {usage.dashboards.slice(0, 10).map((d) => (
            <li key={d.id}>
              <span className="font-medium">{d.name}</span>{" "}
              <span className="text-muted-foreground text-xs">
                ({d.widgetCount} widget
                {d.widgetCount === 1 ? "" : "s"})
              </span>
            </li>
          ))}
          {usage.dashboards.length > 10 && (
            <li className="text-muted-foreground italic">
              +{usage.dashboards.length - 10} more…
            </li>
          )}
        </ul>
        {canWrite && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (!deleteTarget) return;
              setReassignTarget(deleteTarget);
              setReassignChoice("");
              setReassignError(null);
              setDeleteTarget(null);
            }}
          >
            Re-assign widgets to another connection…
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title="Connections"
        titleRef={headingRef}
        meta={
          connections?.length
            ? connectionListMeta(connections.length, sharedCount(connections))
            : "Manage your database connections"
        }
        actions={
          <>
            {probeable.length > 0 && (
              <Button
                variant="secondary"
                onClick={handleTestAll}
                disabled={testAll !== null}
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                {testAll
                  ? `Tested ${testAll.done} of ${testAll.total}…`
                  : "Test all"}
              </Button>
            )}
            {canManageAny && (
              <Button
                onClick={(e) => openDialog({ mode: "create" }, e.currentTarget)}
              >
                <Plus className="mr-2 h-4 w-4" />
                New connection
              </Button>
            )}
          </>
        }
      />

      <ConnectionDialog
        target={dialogTarget}
        onClose={() => setDialogTarget(null)}
        onSaved={handleSaved}
        onCloseAutoFocus={() => returnFocus(returnFocusTo, headingRef.current)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open: boolean) => {
          if (!open) setDeleteTarget(null);
        }}
        action="Delete"
        object="connection"
        name={connections?.find((c) => c.id === deleteTarget)?.name}
        consequences={deleteDescription()}
        confirmDisabled={deleteUsage.isLoading}
        returnFocusTo={returnFocusTo}
        onConfirm={() => {
          if (deleteTarget) {
            // The card leaves once the list refetches: land on the heading.
            setReturnFocusTo(headingRef.current);
            const force =
              !!deleteUsage.data &&
              (deleteUsage.data.widgetCount > 0 ||
                deleteUsage.data.tools.length > 0);
            // mutateAsync, not mutate's per-call onSuccess: a second delete
            // started before this one lands would otherwise drop its toast.
            deleteConnection.mutateAsync({ id: deleteTarget, force }).then(
              () => toast({ title: "Connection deleted" }),
              () => undefined, // a refusal leaves the row; nothing to confirm
            );
            setDeleteTarget(null);
          }
        }}
      />

      <Dialog
        open={reassignTarget !== null}
        onOpenChange={(open: boolean) => {
          if (!open) {
            setReassignTarget(null);
            setReassignChoice("");
            setReassignError(null);
          }
        }}
      >
        {/* #1282: describes itself in the paragraph below — point at that
            instead of duplicating the sentence. */}
        <DialogContent
          aria-describedby="reassign-widgets-desc"
          // No Trigger either (#2125): back to the card's menu button, which
          // stays put — a re-assign moves widgets, not the connection.
          onCloseAutoFocus={() => returnFocusTo?.focus()}
        >
          <DialogHeader>
            <DialogTitle>Re-assign widgets</DialogTitle>
          </DialogHeader>
          {(() => {
            const sourceConn =
              reassignTarget != null
                ? connections?.find((c) => c.id === reassignTarget)
                : null;
            const compatible = (connections ?? []).filter(
              (c) => c.id !== reassignTarget && c.type === sourceConn?.type,
            );
            const connectorName = connectorLabel(connectors, sourceConn?.type);
            return (
              <div className="space-y-4 py-4">
                <p
                  id="reassign-widgets-desc"
                  className="text-sm text-muted-foreground"
                >
                  Pick another {connectorName} connection to migrate widgets to.
                  Queries on widgets are not validated against the target schema
                  — broken queries will show their usual error state.
                </p>
                {compatible.length === 0 ? (
                  <Alert>
                    <AlertDescription>
                      No other {connectorName} connection available. Create one
                      first.
                    </AlertDescription>
                  </Alert>
                ) : (
                  <Field label="Target connection" id="reassign-target">
                    <select
                      id="reassign-target"
                      className={`${fieldBaseClasses} ${controlSizes.default}`}
                      value={reassignChoice}
                      onChange={(e) => setReassignChoice(e.target.value)}
                    >
                      <option value="">Select a connection…</option>
                      {compatible.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {reassignError && (
                  <Alert variant="destructive">
                    <AlertDescription>{reassignError}</AlertDescription>
                  </Alert>
                )}
              </div>
            );
          })()}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setReassignTarget(null)}>
              Cancel
            </Button>
            <LoadingButton
              loading={reassignConnection.isPending}
              loadingText="Re-assigning…"
              disabled={!reassignChoice || reassignConnection.isPending}
              onClick={async () => {
                const target = connections?.find(
                  (c) => c.id === reassignChoice,
                );
                if (!reassignTarget || !target) return;
                setReassignError(null);
                try {
                  const result = await reassignConnection.mutateAsync({
                    fromId: reassignTarget,
                    targetConnectionId: reassignChoice,
                  });
                  toast({
                    title: `Moved ${pluralWidgets(result.widgetsReassigned)} to ${target.name}`,
                  });
                  setReassignTarget(null);
                  setReassignChoice("");
                } catch (err) {
                  setReassignError(
                    err instanceof Error ? err.message : "Re-assign failed",
                  );
                }
              }}
            >
              Re-assign
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* The ground behind the panels, as on the dashboards page (#2219). */}
      <div className="flex-1 space-y-4 bg-page-ground p-4 md:p-7">
        <LoadingOverlay
          loading={isLoading || connectorsQuery.isLoading}
          text="Loading connections…"
        >
          {connections?.length ? (
            <>
              <List
                label="Connections"
                columns={["Name", "Status", "Visibility", "Widgets"]}
              >
                {connections.map((c) => {
                  const status = getConnectionStatus(c.id);
                  const installed = isInstalled(c.type);
                  const { text, tone } = connectionStatusView(status);
                  // The owner manages, or an admin (#901). With its connector
                  // gone there is nothing left to test or configure — only to
                  // delete. Editing is the owner's alone: PATCH answers anyone
                  // else 404 (#2791).
                  const canManage = canManageAny && (c.isOwner || isAdmin);
                  const canUse = canManage && installed;
                  const canEdit = canUse && c.isOwner;
                  const canToggle = isAdmin && c.isOwner;
                  const edit = (opener: HTMLElement | null) =>
                    openDialog(
                      { mode: "edit", id: c.id, name: c.name, type: c.type },
                      opener,
                    );
                  return (
                    <ListRow
                      key={c.id}
                      title={c.name}
                      description={
                        // The Model link sits outside the actions menu: that
                        // stays owner and admin only, and anyone who can use
                        // the connection reads its terms.
                        <span className="flex gap-2">
                          <span className="truncate">
                            {installed
                              ? (c.displayAddress ??
                                connectorLabel(connectors, c.type))
                              : `${c.type} — connector not installed`}
                          </span>
                          {installed && (
                            <a
                              href={withBase(`/model#connection-${c.id}`)}
                              className="relative z-10 shrink-0 text-primary hover:underline"
                            >
                              Model
                            </a>
                          )}
                        </span>
                      }
                      onOpen={canEdit ? (opener) => edit(opener) : undefined}
                      meta={[
                        <StatusCell
                          key="s"
                          text={text}
                          tone={tone}
                          error={
                            status === "error" ? statusErrors[c.id] : undefined
                          }
                          expanded={expandedErrorId === c.id}
                          onToggle={() =>
                            setExpandedErrorId((prev) =>
                              prev === c.id ? null : c.id,
                            )
                          }
                        />,
                        c.visibility === "shared" ? (
                          <Tag key="v">Shared</Tag>
                        ) : (
                          "Private"
                        ),
                        c.widgetCount ?? 0,
                      ]}
                      menu={
                        (canUse || canManage || canToggle) && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                aria-label={`Connection actions for ${c.name}`}
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {canUse && (
                                <DropdownMenuItem
                                  onClick={() => handleTest(c.id)}
                                >
                                  <RefreshCw className="mr-2 h-4 w-4" />
                                  Test Connection
                                </DropdownMenuItem>
                              )}
                              {canUse && (
                                // The copy opens on the source's type,
                                // pre-filled with its non-secret config
                                // (#1042). Secrets never leave the server, so
                                // they are typed again.
                                <DropdownMenuItem
                                  onClick={() =>
                                    openDialog(
                                      {
                                        mode: "create",
                                        type: c.type,
                                        prefillFrom: { id: c.id, name: c.name },
                                      },
                                      focusedMenuTrigger(),
                                    )
                                  }
                                >
                                  <Copy className="mr-2 h-4 w-4" />
                                  Duplicate
                                </DropdownMenuItem>
                              )}
                              {canEdit && (
                                <DropdownMenuItem
                                  onClick={() => edit(focusedMenuTrigger())}
                                >
                                  <Pencil className="mr-2 h-4 w-4" />
                                  Edit
                                </DropdownMenuItem>
                              )}
                              {canToggle && (
                                <DropdownMenuItem
                                  onClick={() =>
                                    updateConnection.mutate({
                                      id: c.id,
                                      visibility:
                                        c.visibility === "shared"
                                          ? "private"
                                          : "shared",
                                    })
                                  }
                                >
                                  <Users className="mr-2 h-4 w-4" />
                                  {c.visibility === "shared"
                                    ? "Make private"
                                    : "Share with workspace"}
                                </DropdownMenuItem>
                              )}
                              {canManage && (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    className="text-destructive focus:text-destructive"
                                    onClick={() => {
                                      setReturnFocusTo(focusedMenuTrigger());
                                      setDeleteTarget(c.id);
                                    }}
                                  >
                                    <Trash2 className="mr-2 h-4 w-4" />
                                    Delete…
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )
                      }
                    />
                  );
                })}
              </List>
              {expandedErrorId && statusErrors[expandedErrorId] && (
                <Alert variant="destructive">
                  <AlertDescription>
                    {connections.find((c) => c.id === expandedErrorId)?.name}
                    {": "}
                    {statusErrors[expandedErrorId]}
                  </AlertDescription>
                </Alert>
              )}
            </>
          ) : (
            !(isLoading || connectorsQuery.isLoading) && (
              <EmptyState
                title="No connections yet"
                description={
                  canManageAny
                    ? "Connect a database to start building dashboards."
                    : "Connections are added by admins and creators. Ask one to share a connection with you."
                }
                action={
                  canManageAny ? (
                    <Button
                      variant="secondary"
                      onClick={(e) =>
                        openDialog({ mode: "create" }, e.currentTarget)
                      }
                    >
                      <Plus className="mr-2 h-4 w-4" />
                      Create your first connection
                    </Button>
                  ) : undefined
                }
                secondaryAction={
                  <a
                    href={DOCS_LINKS.firstDashboard}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    Read the docs
                  </a>
                }
              />
            )
          )}
        </LoadingOverlay>
      </div>
    </div>
  );
}

/**
 * A row's status: a shape and its word. Above the row's stretched link (z-10),
 * a failed one is a button that reveals the error under the list (#1283).
 */
function StatusCell({
  text,
  tone,
  error,
  expanded,
  onToggle,
}: Readonly<{
  text: string;
  tone: StatusTone;
  error?: string;
  expanded: boolean;
  onToggle: () => void;
}>) {
  // The underline sits on the Status itself: a button's text-decoration does
  // not propagate into an inline-flex child.
  const label = (
    <Status
      tone={tone}
      className={
        error
          ? "underline decoration-border-strong underline-offset-[3px] hover:decoration-foreground"
          : undefined
      }
    >
      {text}
    </Status>
  );
  const suffix = error ? `: ${error}` : "";
  return (
    // The error text is in the name, not behind a hover (#1283).
    <output aria-label={`Connection status: ${text}${suffix}`}>
      {error ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          title={error}
          className="relative z-10 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      ) : (
        label
      )}
    </output>
  );
}
