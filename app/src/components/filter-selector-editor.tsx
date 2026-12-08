"use client";

import { useEffect, useRef } from "react";
import { ParamLabelScope } from "@neoboard/components";
import type { FilterEditor } from "@neoboard/components/kit";
import { ChartRenderer } from "@/components/chart-renderer";
import { useParameterStore } from "@/stores/parameter-store";
import type { DashboardFilter } from "@/lib/parameter/dashboard-filters";

type Selector = NonNullable<DashboardFilter["selector"]>;

/** Selector types where one pick is the whole job, so the popover closes on it. */
const CLOSES_ON_PICK = new Set(["select"]);

function SelectorEditor({
  name,
  selector,
  onJump,
  close,
  closeAll,
  label,
}: Readonly<{
  name: string;
  selector: Selector;
  onJump: (pageId: string | undefined, widgetId: string) => void;
  close: () => void;
  closeAll: () => void;
  label: string;
}>) {
  const value = useParameterStore((s) => s.parameters[name]?.value);
  const first = useRef(true);
  const closesOnPick = CLOSES_ON_PICK.has(
    String(selector.chartOptions.parameterType),
  );
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (closesOnPick) close();
    // Only a change of the value closes it, not a new `close` identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <>
      <div className="mb-2 flex items-baseline justify-between gap-4">
        <p className="m-0 text-sm font-medium">{label}</p>
        <button
          type="button"
          onClick={() => {
            closeAll();
            onJump(selector.pageId, selector.widgetId);
          }}
          className="shrink-0 rounded text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Go to selector
        </button>
      </div>
      {/* The heading above names it; the control lists its values directly. */}
      <ParamLabelScope inline>
        <ChartRenderer
          type="parameter-select"
          data={null}
          settings={selector.chartOptions}
          meta={{
            connectionId: selector.connectionId,
            database: selector.database,
            widgetId: selector.widgetId,
            savedWidgetId: selector.widgetId,
          }}
        />
      </ParamLabelScope>
    </>
  );
}

/**
 * What a chip or a Filters row opens (#2626): the filter's source selector as
 * it is configured, rendered by the card's own path, plus a jump to it.
 * Undefined when no selector widget sets the filter.
 */
export function filterSelectorEditor(
  name: string,
  selector: DashboardFilter["selector"],
  onJump: (pageId: string | undefined, widgetId: string) => void,
): FilterEditor | undefined {
  if (!selector) return undefined;
  return ({ close, closeAll, label }) => (
    <SelectorEditor
      name={name}
      selector={selector}
      onJump={onJump}
      close={close}
      closeAll={closeAll}
      label={label}
    />
  );
}
