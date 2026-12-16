"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@neoboard/components";
import { canBuildFor, type Selector } from "@/lib/query-builder/build-state";

// The window carries the graph, the preview chart and the plugin registry: it
// is fetched when Build… is first opened, not with the editor.
const BuildWindow = dynamic(
  () => import("./build-window").then((m) => ({ default: m.BuildWindow })),
  { ssr: false },
);

export interface BuildLauncherProps {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly chartType: string;
  /** The widget's own Database; "" runs on the connection's default. */
  readonly database: string;
  readonly selectors: Selector[];
}

/** Does the Build button show at all? A connector without a builder shows none. */
export const showsBuild = (supported: boolean, chartType: string) =>
  supported && canBuildFor(chartType);

/** The reason Build is off for a widget that sets its own Database (#2664). */
export function overrideNote(database: string) {
  return `Build works on the connection’s default database; this widget runs on “${database}”. Clear Database to build.`;
}

/** The editor's "Build…" button beside Write query, and the window it opens. */
export function BuildButton({
  connectionId,
  connectionName,
  chartType,
  database,
  selectors,
}: BuildLauncherProps) {
  const [open, setOpen] = useState(false);
  // Mounted at the first click, so the chunk is not fetched for an editor
  // that never builds.
  const [used, setUsed] = useState(false);
  // The store sets `database` to undefined on a new connection: "none" too.
  const overridden = !!database;
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        disabled={!connectionId || overridden}
        aria-describedby={overridden ? "build-override-note" : undefined}
        onClick={() => {
          setUsed(true);
          setOpen(true);
        }}
      >
        Build…
      </Button>
      {used && (
        <BuildWindow
          open={open}
          onOpenChange={setOpen}
          connectionId={connectionId}
          connectionName={connectionName}
          chartType={chartType}
          selectors={selectors}
        />
      )}
    </>
  );
}

export function BuildOverrideNote({
  database,
}: Readonly<{ database: string }>) {
  if (!database) return null;
  return (
    <p id="build-override-note" className="text-xs text-muted-foreground">
      {overrideNote(database)}
    </p>
  );
}
