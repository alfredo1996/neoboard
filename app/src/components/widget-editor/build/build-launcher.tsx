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

// Hidden since the editor chat (#2845): nothing renders this button. The
// window, and the picks saved in widgets, stay until the chat has proven itself.

/** The note the editor shows when the widget runs on another database. */
const OVERRIDE_ID = "describe-override-note";

export interface BuildLauncherProps {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly chartType: string;
  /** The widget's own Database; "" runs on the connection's default. */
  readonly database: string;
  readonly selectors: Selector[] | undefined;
}

/** Does the Build button show at all? A connector without a builder shows none. */
export const showsBuild = (supported: boolean, chartType: string) =>
  supported && canBuildFor(chartType);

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
        aria-describedby={overridden ? OVERRIDE_ID : undefined}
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
