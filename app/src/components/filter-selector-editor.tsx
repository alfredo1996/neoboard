"use client";

import { ParamLabelScope } from "@neoboard/components";
import type { FilterEditor } from "@neoboard/components/kit";
import { ChartRenderer } from "@/components/chart-renderer";
import { ParameterSourceMapContext } from "@/components/parameters/parameter-source-map-context";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";
import type { DashboardFilter } from "@/lib/parameter/dashboard-filters";

type Selector = NonNullable<DashboardFilter["selector"]>;

function SelectorEditor({
  selector,
  onJump,
  close,
  closeAll,
  label,
}: Readonly<{
  selector: Selector;
  onJump: (pageId: string | undefined, widgetId: string) => void;
  close: () => void;
  closeAll: () => void;
  label: string;
}>) {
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
      <ParamLabelScope
        inline
        label={selector.label}
        parentLabel={selector.parentLabel}
        // A single select is done on one pick, even of the value it shows.
        onPick={close}
      >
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
  selector: DashboardFilter["selector"],
  onJump: (pageId: string | undefined, widgetId: string) => void,
  parameterSourceMap?: ParameterSourceMap,
): FilterEditor | undefined {
  if (!selector) return undefined;
  // The popover sits outside the card, so it brings the page's selector titles itself.
  return ({ close, closeAll, label }) => (
    <ParameterSourceMapContext.Provider value={parameterSourceMap}>
      <SelectorEditor
        selector={selector}
        onJump={onJump}
        close={close}
        closeAll={closeAll}
        label={label}
      />
    </ParameterSourceMapContext.Provider>
  );
}
