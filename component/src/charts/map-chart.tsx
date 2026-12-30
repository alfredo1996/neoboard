import { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./map-chart.css";
import "leaflet.markercluster";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import { cn } from "@/lib/utils";
import { MAP_CLUSTER } from "./theme";
import { ChartErrorCard } from "./chart-error-card";
import { useDarkMode } from "./use-dark-mode";
import type { StylingRule } from "./styling-rule";
import { resolveStylingRuleColor } from "./styling-rule";
import { escapeHtml, formatNumber } from "./chart-utils";
import { useFormatLocale } from "../lib/format-locale";
import { unknownTilePlaceholders } from "@/components/composed/chart-options/validate-tile-template";

/** `none` draws no basemap at all — plain ground, zero tile requests (#1685). */
export type TileLayerPreset = "osm" | "none";

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  label?: string;
  value?: number;
  color?: string;
  popup?: string;
  properties?: Record<string, unknown>;
}

export interface MapChartProps {
  markers?: MapMarker[];
  center?: [number, number];
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  /** Preset, or any Leaflet URL template (`{s}`, `{z}`, `{x}`, `{y}`, `{r}`) */
  tileLayer?: TileLayerPreset | string;
  /** Plain-text credit for a custom template (escaped); OSM carries its own */
  attribution?: string;
  /**
   * Apply the dark-mode invert filter to the tiles (default). Turn off for a
   * tileset that is already dark, which the filter would flip to light.
   */
  invertTilesInDarkMode?: boolean;
  /** Auto-fit map bounds to markers */
  autoFitBounds?: boolean;
  /** Padding for fitBounds */
  fitBoundsPadding?: [number, number];
  /** Default marker radius in pixels (used when marker has no value) */
  markerSize?: number;
  /** Group nearby markers into clusters that expand on click/zoom */
  clusterMarkers?: boolean;
  /** Show popup when marker is clicked */
  showPopup?: boolean;
  loading?: boolean;
  error?: Error | null;
  onMarkerClick?: (marker: MapMarker) => void;
  /** Rule-based styling rules for marker color/size */
  stylingRules?: StylingRule[];
  /** Resolved parameter values for styling rule evaluation */
  paramValues?: Record<string, unknown>;
  className?: string;
}

export const OSM_TILE_URL =
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
/** Both official OSM templates — with the `{s}` subdomain and without. */
const OSM_HOST_RE = /^https?:\/\/(\{s\}\.)?tile\.openstreetmap\.org\//;
/**
 * How long a replacement tile layer waits for the template to stop changing.
 * The editor feeds every keystroke straight in; each prefix would otherwise
 * fetch a full viewport of tiles from a half-typed host.
 */
const TILE_SETTLE_MS = 300;

const DEFAULT_CENTER: [number, number] = [40, -3];
const DEFAULT_ZOOM = 3;
/**
 * Module-level default so an omitted `fitBoundsPadding` prop keeps a stable
 * identity across renders. An inline `[20, 20]` default literal would be a
 * fresh array every render, re-triggering the fit-bounds effect and snapping
 * the user's pan/zoom back on any unrelated re-render.
 */
const DEFAULT_FIT_PADDING: [number, number] = [20, 20];

/**
 * Resolve the tile layer: `null` for the `none` preset, else a URL template
 * and its attribution. Empty or missing input means OpenStreetMap.
 *
 * The default used to switch on theme between `carto-light` and `carto-dark`.
 * CARTO now requires an API key for `basemaps.cartocdn.com` and, without one,
 * returns HTTP 200 with a real PNG that has "API KEY REQUIRED" burned into the
 * image — so every map in the product rendered watermarked while nothing
 * errored, logged or fell back (#1529). Those presets are gone (#1685): the
 * editor takes any template as text, so a keyed CARTO URL still works.
 *
 * OSM needs no key. It has no dark variant, so dark mode is handled by a CSS
 * filter on `.leaflet-tile-pane` (see `design-tokens.css`) rather than by swapping
 * providers here — which is why this no longer depends on the theme at all.
 *
 * Attribution: the OSM template always carries the OSM credit — the editor
 * ships it next to an empty attribution field, and OSM tiles without credit
 * would break their terms. A custom server gets exactly what the user typed
 * and nothing else; crediting OSM for someone else's tiles is a licensing
 * statement, not a cosmetic one. Leaflet injects attribution as innerHTML and
 * the text comes from a dashboard creator, so it is escaped — a plain-text
 * credit is what attribution needs, and a viewer's page is not the creator's
 * to script. The preset keeps its link.
 *
 * A template with a placeholder Leaflet cannot fill (`{apikey}`, `{id}`, a
 * `{Z}` typo) also yields `null`: Leaflet throws for it synchronously from
 * `addTo`, which latched the chart's error boundary until the editor was
 * reopened. The option's `validate` hook says why in the panel.
 */
export function resolveTileLayer(
  tileLayer: string | undefined,
  attribution?: string,
): { url: string; attribution: string } | null {
  const value = tileLayer?.trim();
  if (value === "none") return null;
  const url = !value || value === "osm" ? OSM_TILE_URL : value;
  if (unknownTilePlaceholders(url).length > 0) return null;
  const typed = attribution?.trim();
  let credit = "";
  if (typed) credit = escapeHtml(typed);
  else if (OSM_HOST_RE.test(url)) credit = OSM_ATTRIBUTION;
  return { url, attribution: credit };
}

/**
 * Cluster diameter in px: 20 + 3*sqrt(count), the approved mock's formula,
 * capped at 64 (owner, #2230): past about 200 points only the number grows.
 */
export function clusterIconSize(count: number): number {
  return Math.min(64, Math.round(20 + 3 * Math.sqrt(count)));
}

function buildClusterIcon(count: number, dark: boolean) {
  const { fill, ink, ring } = MAP_CLUSTER[dark ? "dark" : "light"];
  const d = clusterIconSize(count);
  return L.divIcon({
    html: `<div style="display:grid;place-items:center;width:${d}px;height:${d}px;border-radius:50%;background:${fill};color:${ink};font-weight:600;font-size:12px;line-height:1;font-variant-numeric:tabular-nums;box-shadow:0 0 0 2px ${ring}">${count}</div>`,
    className: "",
    iconSize: [d, d],
  });
}

/** A single marker's clickable circle is never smaller than this diameter. */
const MARKER_HIT_DIAMETER = 24;

/**
 * What two sets of markers are compared by. `properties` is typed unknown:
 * JSON alone throws on a BigInt and drops a key holding undefined, and a
 * cycle has no content to compare, so that array only equals itself.
 */
function markersContentKey(markers: MapMarker[]): unknown {
  try {
    return JSON.stringify(markers, (_, v: unknown) => {
      if (typeof v === "bigint") return `\u0000bigint ${v}`;
      return v === undefined ? "\u0000undefined" : v;
    });
  } catch {
    return markers;
  }
}

function buildPropertiesTooltip(
  marker: MapMarker,
  locale: string | undefined,
): string {
  const parts: string[] = [];
  if (marker.label) parts.push(`<b>${escapeHtml(marker.label)}</b>`);
  if (marker.properties && Object.keys(marker.properties).length > 0) {
    for (const [k, v] of Object.entries(marker.properties)) {
      // A number follows the dashboard's locale (#2483); no locale is String().
      const text =
        locale && typeof v === "number"
          ? formatNumber(v, { context: "tooltip", locale })
          : String(v);
      parts.push(`<b>${escapeHtml(k)}:</b> ${escapeHtml(text)}`);
    }
  }
  return parts.join("<br/>");
}

/** What `MapChart` hands down: the props it defaults are always there. */
type ResolvedMapChartProps = MapChartProps &
  Required<
    Pick<
      MapChartProps,
      | "markers"
      | "center"
      | "zoom"
      | "minZoom"
      | "maxZoom"
      | "invertTilesInDarkMode"
      | "autoFitBounds"
      | "fitBoundsPadding"
      | "markerSize"
      | "clusterMarkers"
      | "showPopup"
      | "loading"
      | "error"
    >
  >;

function LeafletMap({
  markers,
  center,
  zoom,
  minZoom,
  maxZoom,
  tileLayer,
  attribution,
  invertTilesInDarkMode,
  autoFitBounds,
  fitBoundsPadding,
  markerSize,
  clusterMarkers,
  showPopup,
  loading,
  error,
  onMarkerClick,
  stylingRules,
  paramValues,
  className,
}: Readonly<ResolvedMapChartProps>) {
  const dark = useDarkMode();
  const locale = useFormatLocale();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  /** Set once a tile layer has been replaced; later adds wait to settle. */
  const tileSettleRef = useRef(false);
  /** The current fit, so the ResizeObserver can run it without re-arming. */
  const fitToMarkersRef = useRef<(() => void) | null>(null);
  /** True from our fitBounds to its moveend: that movement is not the viewer's. */
  const fittingRef = useRef(false);
  /** The viewer panned or zoomed, so the automatic fit stands down (#2773). */
  const userMovedRef = useRef(false);

  // Leaflet's LatLng constructor throws on non-finite input, and MapChart does
  // not go through BaseChart's setOption try/catch — so one row whose latitude
  // column held "40.7128 N" took down the entire map, all 999 good markers
  // with it, showing only "Chart failed to render" (#1288). Filtered here
  // rather than in the map transform because markers reaching this component
  // are not required to have come from it.
  const finiteMarkers = useMemo(
    () =>
      markers.filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng)),
    [markers],
  );
  const skippedCount = markers.length - finiteMarkers.length;
  // A refresh hands over a new array with the same rows. Keep the previous one
  // while the content is equal, so neither the layer nor the view changes.
  const markersKey = useMemo(
    () => markersContentKey(finiteMarkers),
    [finiteMarkers],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- finiteMarkers: a new array on every refresh; markersKey is its content, so the array is taken again only when that changes
  const validMarkers = useMemo(() => finiteMarkers, [markersKey]);

  // Latest-ref for the click callback so a fresh inline `onMarkerClick`
  // identity (the common case — parents pass an arrow) does not re-run the
  // marker-build effect and tear down/rebuild every marker on each render.
  const onMarkerClickRef = useRef(onMarkerClick);
  onMarkerClickRef.current = onMarkerClick;

  // Split so the swap effect can depend on two strings; `none` yields
  // neither, and the effect below then owns an empty tile pane.
  const tile = resolveTileLayer(tileLayer, attribution);
  const tileUrl = tile?.url;
  const tileAttribution = tile?.attribution;
  // Latest-ref so a settled layer is born with the credit current at settle
  // time, without the swap effect depending on the attribution. Assigned in
  // an effect declared before the swap effect, so it is current by the time
  // that effect adds a layer in the same commit.
  const tileAttributionRef = useRef(tileAttribution);
  useEffect(() => {
    tileAttributionRef.current = tileAttribution;
  }, [tileAttribution]);

  // Initialize map. The tile layer is added by the swap effect below, which
  // also runs on mount — adding one here too meant every map built two and
  // tore the first down a tick later.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center,
      zoom,
      minZoom,
      maxZoom,
    });

    markersLayerRef.current = (
      clusterMarkers ? L.markerClusterGroup() : L.layerGroup()
    ).addTo(map);
    mapRef.current = map;

    // Every pan and zoom starts with `movestart`; a resize never fires it. Our
    // own fit is told apart by a flag cleared on `moveend`. A drag is always
    // the viewer's.
    map.on("movestart", () => {
      if (!fittingRef.current) userMovedRef.current = true;
    });
    map.on("dragstart", () => {
      userMovedRef.current = true;
    });
    map.on("moveend", () => {
      fittingRef.current = false;
    });

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
      // Fit again at every size: a card coming back on screen grows from 0
      // over the grid's transition, so the first size is not the final one
      // (#1398, #2782). `fit` stands down once the viewer has moved the map.
      fitToMarkersRef.current?.();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      // Leaflet's zoom animation arms a bare `setTimeout(_onZoomTransitionEnd,
      // 250)` that `map.remove()` never cancels — unmounting mid-zoom lets it
      // fire against a map whose `_mapPane` has just been deleted and throw
      // "Cannot read properties of undefined (reading '_leaflet_pos')".
      // `_onZoomTransitionEnd` early-returns on a falsy `_animatingZoom`, so
      // clearing the flag disarms both that timer and the transitionend path.
      (map as L.Map & { _animatingZoom: boolean })._animatingZoom = false;
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      tileLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- center, zoom, minZoom, maxZoom, clusterMarkers: the map is built once. The center/zoom effect moves it while auto-fit is off (with it on, a new center or zoom is ignored, markers or not), the markers effect swaps the cluster layer, and MapChart remounts on new zoom limits
  }, []);

  // Add the tile layer on mount and swap it when the template changes. The
  // first layer of a map is added at once; a replacement waits for the
  // template to settle, since the editor sends every keystroke.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
      tileSettleRef.current = true;
    }
    if (!tileUrl) return;
    const add = () => {
      tileLayerRef.current = L.tileLayer(tileUrl, {
        attribution: tileAttributionRef.current,
      }).addTo(map);
    };
    if (!tileSettleRef.current) {
      add();
      return;
    }
    const timer = setTimeout(add, TILE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [tileUrl]);

  // Swap the credit in place: recreating the layer for it re-fetched every
  // visible tile per character typed into the Attribution field. The layer's
  // own `options.attribution` is updated too, because Leaflet reads
  // `getAttribution()` again when the layer is eventually removed.
  useEffect(() => {
    const map = mapRef.current;
    const layer = tileLayerRef.current;
    if (!map || !layer || layer.options.attribution === tileAttribution) return;
    map.attributionControl?.removeAttribution(layer.options.attribution ?? "");
    layer.options.attribution = tileAttribution;
    map.attributionControl?.addAttribution(tileAttribution ?? "");
  }, [tileAttribution]);

  // Update center/zoom (only when not auto-fitting)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || autoFitBounds) return;
    map.setView(center, zoom);
  }, [center, zoom, autoFitBounds]);

  // Update markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Swap layer type if clusterMarkers changed
    if (markersLayerRef.current) {
      map.removeLayer(markersLayerRef.current);
    }
    const layer = (
      clusterMarkers
        ? L.markerClusterGroup({
            showCoverageOnHover: false,
            maxClusterRadius: 36,
            iconCreateFunction: (c) =>
              buildClusterIcon(c.getChildCount(), dark),
          })
        : L.layerGroup()
    ).addTo(map);
    // A cluster group ignores `moveend` while its own zoom animation runs, so a
    // fit that lands then leaves markers undrawn: repeat the event once it is
    // done (#2782). A plain layer group never fires this.
    layer.on("animationend", () => map.fire("moveend"));
    markersLayerRef.current = layer;

    validMarkers.forEach((m) => {
      // Rule-based color: evaluate against marker.value
      const ruleColor =
        stylingRules?.length && m.value != null
          ? resolveStylingRuleColor(m.value, stylingRules, paramValues)
          : undefined;
      const markerColor =
        ruleColor ?? m.color ?? MAP_CLUSTER[dark ? "dark" : "light"].fill;

      const radius = m.value ? Math.min(Math.max(m.value, 4), 30) : markerSize;
      // The visible dot is `radius`; an invisible stroke (opacity 0 still
      // takes pointer events) widens the hit area to 24px. ponytail: SVG
      // renderer only — a preferCanvas map would ignore the stroke in hit-tests.
      const circleMarker = L.circleMarker([m.lat, m.lng], {
        radius,
        fillColor: markerColor,
        color: markerColor,
        weight: Math.max(1, MARKER_HIT_DIAMETER - 2 * radius),
        opacity: 0,
        fillOpacity: 0.75,
      });

      // Tooltip: properties take priority, then label
      const tooltipHtml = buildPropertiesTooltip(m, locale);
      if (tooltipHtml) {
        circleMarker.bindTooltip(tooltipHtml);
      } else if (m.label) {
        circleMarker.bindTooltip(m.label);
      }

      // Popup: bind only when showPopup is enabled
      if (showPopup && m.popup) {
        circleMarker.bindPopup(m.popup);
      }

      // Always bind via the ref wrapper so the latest handler is invoked
      // without making `onMarkerClick` an effect dependency.
      circleMarker.on("click", () => onMarkerClickRef.current?.(m));

      circleMarker.addTo(layer);
    });
  }, [
    validMarkers,
    markerSize,
    clusterMarkers,
    showPopup,
    stylingRules,
    paramValues,
    dark,
    locale,
  ]);

  // Switching Auto-fit off or on starts over: turning it on must fit.
  useEffect(() => {
    userMovedRef.current = false;
  }, [autoFitBounds]);

  // Auto-fit bounds — kept in its own effect so that rebuilding markers (for a
  // style/handler change) never re-fits the map. Re-fitting happens when the
  // markers' content or the container's size changes, and never once the viewer
  // has moved the map; a parameter change remounts the chart, so it starts fresh.
  useEffect(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el || !autoFitBounds || validMarkers.length === 0) {
      fitToMarkersRef.current = null;
      return;
    }

    const fit = () => {
      if (userMovedRef.current) return;
      // fitBounds against a container no bigger than its own padding resolves
      // to maxZoom, and the map is left zoomed past every marker — the white
      // rectangle in #1398. A dashboard page that is not on screen measures 0,
      // so the ResizeObserver runs the fit when the size arrives.
      const [padX, padY] = fitBoundsPadding;
      if (el.clientWidth <= 2 * padX || el.clientHeight <= 2 * padY) return;
      // Leaflet caches the container size it saw at construction, and
      // getBoundsZoom works off that cache — so a map built before layout
      // settled fits against 0x0 and returns maxZoom even though the DOM now
      // reports a real width. Re-measure first (#1398).
      map.invalidateSize({ animate: false });
      const bounds = L.latLngBounds(
        validMarkers.map((m) => [m.lat, m.lng] as [number, number]),
      );
      // After invalidateSize, whose own `moveend` would clear it too early.
      fittingRef.current = true;
      // Not animated: Leaflet drops a view change that arrives during a zoom
      // animation, which would lose the fit for the next size.
      map.fitBounds(bounds, { padding: fitBoundsPadding, animate: false });
    };

    fitToMarkersRef.current = fit;
    fit();
  }, [validMarkers, autoFitBounds, fitBoundsPadding]);

  if (error) {
    return (
      <ChartErrorCard className={className}>{error.message}</ChartErrorCard>
    );
  }

  return (
    <div className={cn("relative h-full w-full", className)}>
      <div
        ref={containerRef}
        className="h-full w-full"
        data-testid="map-chart"
        // `.dark [data-invert-tiles] .leaflet-tile-pane` in design-tokens.css
        data-invert-tiles={invertTilesInDarkMode ? "" : undefined}
      />
      {skippedCount > 0 && (
        // Dropping the rows silently would hide the data problem, which is the
        // part the operator can actually fix.
        <div
          role="status"
          className="absolute bottom-2 left-2 z-[1000] rounded bg-background/90 px-2 py-1 text-xs text-muted-foreground"
        >
          {skippedCount} rows skipped (invalid coordinates)
        </div>
      )}
      {!loading && markers.length === 0 && (
        // <output> carries the implicit "status" role (Sonar S6819).
        <output className="pointer-events-none absolute inset-0 z-[1000] flex items-center justify-center text-sm font-normal text-muted-foreground">
          No data
        </output>
      )}
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center bg-card/60 z-[1000]">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
        </div>
      )}
    </div>
  );
}

// New zoom limits, new map. Leaflet has setMinZoom/setMaxZoom, but a limit past
// the current zoom moves the map, which reads as the viewer's move and stops
// auto-fit, and the cluster layer reads the limits only when added or cleared.
// The cost: each change of a limit (the editor preview, as the author types it)
// drops the pan and zoom, closes an open popup and loads the tiles again.
// The defaults live here, on the export, where Storybook autodocs reads them.
function MapChart({
  markers = [],
  center = DEFAULT_CENTER,
  zoom = DEFAULT_ZOOM,
  minZoom = 0,
  maxZoom = 18,
  invertTilesInDarkMode = true,
  autoFitBounds = false,
  fitBoundsPadding = DEFAULT_FIT_PADDING,
  markerSize = 6,
  clusterMarkers = false,
  showPopup = true,
  loading = false,
  error = null,
  ...rest
}: Readonly<MapChartProps>) {
  return (
    <LeafletMap
      key={`${minZoom}:${maxZoom}`}
      {...rest}
      markers={markers}
      center={center}
      zoom={zoom}
      minZoom={minZoom}
      maxZoom={maxZoom}
      invertTilesInDarkMode={invertTilesInDarkMode}
      autoFitBounds={autoFitBounds}
      fitBoundsPadding={fitBoundsPadding}
      markerSize={markerSize}
      clusterMarkers={clusterMarkers}
      showPopup={showPopup}
      loading={loading}
      error={error}
    />
  );
}

export { MapChart };
