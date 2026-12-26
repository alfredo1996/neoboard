/**
 * The Build window's state (#2664) and what is derived from it: the picks the
 * route takes, the graph that draws the Model, and which selectors fit a
 * filter. Pure. The app writes no query text; it only names things the
 * connector's own options offered.
 *
 * Browser code: type imports only from `@neoboard/connection`, whose runtime
 * barrel pulls the database drivers. The typed-value check comes from the
 * SDK's `values` subpath, which imports nothing.
 */
import type {
  BuilderFilter,
  BuilderPath,
  BuilderPicks,
  BuilderSort,
  BuilderSteps,
  FieldOptions,
  FieldRef,
  FilterOp,
  MeasureFn,
  PathStep,
  StepOptions,
  ValueType,
} from "@neoboard/connection";
import { typedValueProblem } from "@neoboard/connector-sdk/values";

// Mirrors of the SDK's limits; the route enforces the real ones.
export const MAX_FOLLOWED = 3;
export const MAX_FILTER_LINES = 3;
/** The most fields a list shows; a filled list is held to it too (#2663). */
export const MAX_LIST_FIELDS = 6;
export const DEFAULT_ROWS = 10;
export const DEFAULT_PATH_ROWS = 50;

export const FILTER_OP_LABELS: ReadonlyArray<readonly [FilterOp, string]> = [
  ["=", "="],
  ["!=", "≠"],
  ["<", "<"],
  ["<=", "≤"],
  [">", ">"],
  [">=", "≥"],
];

// ── What the route answers ──────────────────────────────────────────

export interface FollowOption extends PathStep {
  displayName: string;
  entityDisplayName: string;
}
export interface FieldAnswer extends FieldOptions {
  displayName: string;
}
export interface StepAnswer extends Omit<StepOptions, "fields"> {
  displayName: string;
  fields: FieldAnswer[];
}
export interface OptionsAnswer {
  steps: BuilderSteps;
  entities: Array<{ entity: string; displayName: string }>;
  follow: FollowOption[];
  path: StepAnswer[];
}

// ── The state ───────────────────────────────────────────────────────

export type SortKey = "largest" | "smallest" | "az" | "za";

export interface FilterDraft {
  step: number;
  field: string;
  op: FilterOp;
  /** A selector's parameter name; "" until chosen. */
  parameter: string;
  /** What the creator typed, as typed (#2837). Never set with a selector. */
  value?: string;
  /** The field was switched to the dashboard's selectors. */
  selector?: boolean;
}

export interface MeasureDraft {
  fn: MeasureFn;
  step: number;
  field: string;
}

export interface BuildState {
  path: BuilderPath | null;
  shape: BuilderPicks["shape"];
  measure: MeasureDraft | null;
  group: FieldRef | null;
  fields: FieldRef[];
  filters: FilterDraft[];
  sort: SortKey;
  /** null: the shape's own default (10 rows, 50 for the path itself). */
  rows: number | null;
}

export const emptyState = (): BuildState => ({
  path: null,
  shape: "measureByGroup",
  measure: null,
  group: null,
  fields: [],
  filters: [],
  sort: "largest",
  rows: null,
});

export const defaultRows = (shape: BuilderPicks["shape"]) =>
  shape === "path" ? DEFAULT_PATH_ROWS : DEFAULT_ROWS;

/** Which chart types Build writes a query for. */
const BUILDABLE = new Set([
  "bar",
  "line",
  "pie",
  "table",
  "single-value",
  "graph",
]);
export const canBuildFor = (chartType: string) => BUILDABLE.has(chartType);

/** The shapes a chart can be fed, the first being the default. */
export function shapesFor(
  chartType: string,
  steps: BuilderSteps,
): BuilderPicks["shape"][] {
  if (chartType === "graph") return steps.path ? ["path"] : [];
  if (chartType === "single-value") return ["measure"];
  if (chartType === "table") return ["fields", "measureByGroup"];
  return ["measureByGroup"];
}

// ── The path ────────────────────────────────────────────────────────

export const entitiesOf = (path: BuilderPath | null): string[] =>
  path ? [path.start, ...path.steps.map((s) => s.entity)] : [];

export const startPath = (entity: string): BuilderPath => ({
  start: entity,
  steps: [],
});

export const follow = (path: BuilderPath, step: PathStep): BuilderPath => ({
  ...path,
  steps: [...path.steps, step],
});

export const sameStep = (a: PathStep, b: PathStep) =>
  a.relationship === b.relationship &&
  a.direction === b.direction &&
  a.entity === b.entity;

/**
 * Is `next` the path `prev` with steps added (or the same)? Then the step
 * numbers in the picks still name the same entities; on any other path they
 * would re-bind to a same-named field of another entity.
 */
export const extendsPath = (
  prev: BuilderPath | null,
  next: BuilderPath | null,
) =>
  !!next &&
  (!prev ||
    (prev.start === next.start &&
      prev.steps.every(
        (s, i) => !!next.steps[i] && sameStep(s, next.steps[i]),
      )));

// ── The Model as a graph ────────────────────────────────────────────

/** The slice of an ontology term the map reads. */
export interface ModelTerm {
  kind: string;
  key: string;
  displayName?: string;
  hidden?: boolean;
  orphaned?: boolean;
  joins?: Array<{ from: string; to: string; fromColumns?: string[] }>;
}

export interface ModelEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  relationship: string;
}

/**
 * A relationship's name on the map. A join that names its own columns is a
 * foreign key: it reads as its column (`movie_id`), whatever its stored key.
 */
function relationshipLabel(term: ModelTerm, columns?: string[]) {
  if (term.displayName) return term.displayName;
  return columns?.length ? columns.join(", ") : term.key;
}

export const edgeId = (relationship: string, source: string, target: string) =>
  JSON.stringify([relationship, source, target]);

/** Entities become nodes, every join of a relationship an edge. */
export function modelGraph(terms: ModelTerm[]) {
  const { nodes: bare, edges } = drawGraph(terms);
  return { nodes: place(bare, edges), edges };
}

/**
 * Where each entity sits (#2664). The pair with most relationships between
 * them goes side by side on one row, far enough apart for every name to lie
 * flat between them; the others fan out above and below the row. When that
 * would put two entities closer than 0.7 of a span, they stand on a ring
 * whose neighbours are a pair's SPAN apart, so every name still lies flat (the
 * map's zoom does the rest); above WIDE_RING_MAX entities the ring is
 * tighter and walks the joins, so the entities' names stay readable.
 * ponytail: a heuristic; a Model of hundreds wants a real layout.
 */
const SPAN = 520;
// What a name needs between two rims: about 40 units a character, measured on
// the map (a gap of 360 shows 8 of "customer_id" before it is cut), so a
// longer name than ACTED_IN (8) widens the span.
const PER_CHAR = 40;
const NODE = 80; // a node is 80 from its centre ("large" 1.6 × 50)
const spanFor = (edges: ModelEdge[]) =>
  Math.max(
    SPAN,
    2 * NODE +
      // A loop's name is drawn beside its entity, not between two.
      PER_CHAR *
        Math.max(
          0,
          ...edges
            .filter((e) => e.source !== e.target)
            .map((e) => e.label.length),
        ),
  );
// The map draws a node bigger than its NODE once it is zoomed out, so two
// entities nearer than this share of a span touch on screen.
const CLEAR_OF_SPAN = 0.7;
// Up to this many entities the ring keeps a span between neighbours, so every
// name lies flat. Above it the map is too wide to read an entity's name, and
// the names matter more than the relationships', which the lists under the map
// give: neighbours stand TIGHT_GAP apart, the least that keeps two drawn nodes
// clear in a 780 x 250 pane (340 touched at 12 entities; measured, #2664).
const WIDE_RING_MAX = 7;
const TIGHT_GAP = 400;
type Spot = { x: number; y: number };

function handPlace(
  nodes: Array<{ id: string }>,
  edges: ModelEdge[],
  span: number,
) {
  const weight = new Map<string, number>();
  for (const e of edges) {
    if (e.source === e.target) continue; // a loop is no pair
    // By character: localeCompare calls two different keys equal ("Café" in
    // its two Unicode forms), and one pair would then count as two.
    const k = JSON.stringify(
      [e.source, e.target].sort((a, b) => (a < b ? -1 : 1)),
    );
    weight.set(k, (weight.get(k) ?? 0) + 1);
  }
  const heaviest = [...weight.entries()].sort((a, b) => b[1] - a[1])[0];
  const pair: string[] = heaviest ? JSON.parse(heaviest[0]) : [];
  const first = nodes.filter((n) => pair.includes(n.id));
  const rest = nodes.filter((n) => !pair.includes(n.id));
  // Without a pair, the first two entities are the row.
  const row = first.length ? first : nodes.slice(0, 2);
  const others = first.length ? rest : nodes.slice(2);
  const spots = new Map<string, Spot>();
  row.forEach((n, i) => spots.set(n.id, { x: i * span, y: 0 }));
  others.forEach((n, i) =>
    spots.set(n.id, {
      x: (span * (i + 1)) / (others.length + 1),
      y: (i % 2 === 0 ? -1 : 1) * span * (span > SPAN ? 0.87 : 0.5),
    }),
  );
  return spots;
}

function ring(nodes: Array<{ id: string }>, span: number) {
  const r = span / (2 * Math.sin(Math.PI / nodes.length));
  return new Map<string, Spot>(
    nodes.map((n, i) => {
      const a = (2 * Math.PI * i) / nodes.length;
      return [n.id, { x: r * Math.cos(a), y: r * Math.sin(a) }];
    }),
  );
}

/** The nodes in walking order, so joined entities stand next to each other. */
function walked<N extends { id: string }>(nodes: N[], edges: ModelEdge[]) {
  const next = new Map(nodes.map((n) => [n.id, [] as string[]]));
  for (const e of edges) {
    next.get(e.source)?.push(e.target);
    next.get(e.target)?.push(e.source);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: N[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(byId.get(id)!);
    next.get(id)!.forEach(visit);
  };
  nodes.forEach((n) => visit(n.id));
  return out;
}

function place<N extends { id: string }>(nodes: N[], edges: ModelEdge[]) {
  const span = spanFor(edges);
  let spots = handPlace(nodes, edges, span);
  const all = [...spots.values()];
  const crowded = all.some((a, i) =>
    all
      .slice(i + 1)
      .some((b) => Math.hypot(a.x - b.x, a.y - b.y) < CLEAR_OF_SPAN * span),
  );
  if (crowded) {
    spots =
      nodes.length > WIDE_RING_MAX
        ? ring(walked(nodes, edges), TIGHT_GAP)
        : ring(nodes, span);
  }
  return nodes.map((n) => ({ ...n, ...spots.get(n.id)! }));
}

/**
 * The longest start ending in "." that every key has, and has more than. A
 * fact about the strings on screen, not about any connector's naming.
 */
function sharedPrefix(keys: string[]) {
  let prefix = keys[0] ?? "";
  do {
    prefix = prefix.slice(0, prefix.slice(0, -1).lastIndexOf(".") + 1);
  } while (
    prefix &&
    !keys.every((k) => k.length > prefix.length && k.startsWith(prefix))
  );
  return prefix;
}

/**
 * The entities as nodes. `label` is what is drawn in the node, where there is
 * room for a few characters: the shared prefix goes (#2784), unless what is
 * left is another entity's name, short or whole. `labels` keeps the whole name,
 * for the lists.
 */
function drawNodes(entities: ModelTerm[]) {
  const cut = sharedPrefix(entities.map((t) => t.key)).length;
  const names = entities.map((t) => ({
    key: t.key,
    full: t.displayName || t.key,
    short: t.displayName || t.key.slice(cut),
  }));
  // How many entities could be drawn under each name.
  const times = new Map<string, number>();
  for (const { full, short } of names)
    for (const name of new Set([full, short]))
      times.set(name, (times.get(name) ?? 0) + 1);
  return names.map(({ key, full, short }) => ({
    id: key,
    label: times.get(short)! > 1 ? full : short,
    labels: [full],
    // A fixed size: the map shows structure, not counts.
    value: 50,
  }));
}

function drawGraph(terms: ModelTerm[]) {
  const shown = terms.filter((t) => !t.hidden && !t.orphaned);
  const nodes = drawNodes(shown.filter((t) => t.kind === "entity"));
  const known = new Set(nodes.map((n) => n.id));
  const edges: ModelEdge[] = shown
    .filter((t) => t.kind === "relationship")
    .flatMap((t) =>
      (t.joins ?? [])
        .filter((j) => known.has(j.from) && known.has(j.to))
        .map((j) => ({
          id: edgeId(t.key, j.from, j.to),
          source: j.from,
          target: j.to,
          label: relationshipLabel(t, j.fromColumns),
          relationship: t.key,
        })),
    );
  return { nodes, edges };
}

/** The entities ringed and the relationships made bold for a path. */
export function pathHighlight(path: BuilderPath | null) {
  if (!path) return { nodeIds: [], edgeIds: [] };
  let here = path.start;
  const edgeIds = path.steps.map((s) => {
    const id =
      s.direction === "out"
        ? edgeId(s.relationship, here, s.entity)
        : edgeId(s.relationship, s.entity, here);
    here = s.entity;
    return id;
  });
  return { nodeIds: [...new Set(entitiesOf(path))], edgeIds };
}

/**
 * The step a click on a relationship follows from the path's end, or
 * undefined when the connector does not offer it from there.
 */
export function stepForEdge(
  edge: Pick<ModelEdge, "relationship" | "source" | "target">,
  last: string,
  offers: FollowOption[],
): PathStep | undefined {
  const direction = edge.source === last ? "out" : "in";
  const entity = direction === "out" ? edge.target : edge.source;
  if (edge.source !== last && edge.target !== last) return undefined;
  const found = offers.find(
    (o) =>
      o.relationship === edge.relationship &&
      o.direction === direction &&
      o.entity === entity,
  );
  // Only the step: its names ride along in the offer, never in the picks.
  return found && { relationship: found.relationship, direction, entity };
}

// ── Selectors that fit a filter ─────────────────────────────────────

export interface Selector {
  /** The parameter's name, as `$param_<name>` will carry it. */
  name: string;
  title: string;
  /** The selector widget's own kind (`select`, `text`, `date`, …). */
  kind: string;
}

/**
 * The selector kinds that send ONE value the field can be compared with. A
 * range or a multi-select sends no single value, so none is offered (the
 * server cannot see the dashboard; the engine review of #1696).
 */
const FITS: Record<ValueType, readonly string[]> = {
  number: ["select", "text"],
  text: ["select", "text"],
  boolean: ["select", "text"],
  // A month or a year date selector sends `2024-03` or `2024`, no day.
  date: ["date"],
};

const VALUE_WORD: Record<ValueType, string> = {
  number: "numbers",
  text: "text",
  boolean: "true or false",
  date: "dates",
};
const SENDS_WORD: Record<ValueType, string> = {
  number: "one number",
  text: "one text",
  boolean: "one value",
  date: "one date",
};
const KIND_WORD: Record<string, string> = {
  "multi-select": "a multi-select",
  "date-range": "a date range",
  "date-month": "a month",
  "date-year": "a year",
  "number-range": "a number range",
  "date-relative": "a relative date",
};

export function fittingSelectors(
  valueType: ValueType | undefined,
  selectors: Selector[] = [],
) {
  const kinds = valueType ? FITS[valueType] : [];
  return {
    fits: selectors.filter((s) => kinds.includes(s.kind)),
    rest: selectors.filter((s) => !kinds.includes(s.kind)),
  };
}

/** The one line under Where: why these selectors and not the others. */
export function selectorReason(
  fieldLabel: string,
  valueType: ValueType | undefined,
  selectors: Selector[],
): string {
  if (!valueType) return "";
  const { fits, rest } = fittingSelectors(valueType, selectors);
  const head = `${fieldLabel} holds ${VALUE_WORD[valueType]}, so only selectors that send ${SENDS_WORD[valueType]} are offered`;
  const names = fits.length ? `: ${fits.map((s) => s.title).join(", ")}` : "";
  const out = rest
    .filter((s) => KIND_WORD[s.kind])
    .map((s) => `“${s.title}” (${KIND_WORD[s.kind]}) is not`);
  const tail = out.length ? ` ${out.join("; ")}.` : "";
  return `${head}${names}.${tail}`;
}

// ── Reconciling the state with what the connector offers ────────────

const fieldAt = (path: StepAnswer[], ref: FieldRef | null) =>
  ref ? path[ref.step]?.fields.find((f) => f.field === ref.field) : undefined;

const prefer = (fields: FieldAnswer[], pred: (f: FieldAnswer) => boolean) => {
  const ok = fields.filter(pred);
  return ok.find((f) => f.field === "name") ?? ok[0];
};

const measureOk = (steps: StepAnswer[], m: BuildState["measure"]) =>
  m &&
  (m.fn === "count"
    ? steps[m.step]?.count
    : fieldAt(steps, m)?.measures.includes(m.fn as never));

/** The listed fields that still exist, else the first two a list can show. */
function keptFields(steps: StepAnswer[], fields: FieldRef[]): FieldRef[] {
  const kept = fields.filter((r) => fieldAt(steps, r)?.group);
  if (kept.length) return kept;
  return (steps[0]?.fields ?? [])
    .filter((f) => f.group)
    .slice(0, 2)
    .map((f) => ({ step: 0, field: f.field }));
}

/**
 * The state made valid against fresh options: a pick that names a step or a
 * field the path no longer offers is dropped, an empty one gets a default.
 * A filter is never invented and never dropped: one whose field left the Model
 * stays, unfinished. A new path drops its own filters (the window).
 */
export function reconcile(
  state: BuildState,
  options: OptionsAnswer,
  chartType: string,
): BuildState {
  const shapes = shapesFor(chartType, options.steps);
  const shape = shapes.includes(state.shape)
    ? state.shape
    : (shapes[0] ?? state.shape);
  const steps = options.path;
  const last = steps.length - 1;
  const next: BuildState = { ...state, shape };
  // A connector that writes no typed values offers the selectors only.
  if (!options.steps.typedValues) {
    next.filters = state.filters.map(({ value: _value, ...f }) => f);
  }

  if (!state.path) return next;
  if (shape === "path") return next;

  if (!measureOk(steps, state.measure)) {
    const first = steps.findIndex((s) => s.count);
    next.measure = first >= 0 ? { fn: "count", step: first, field: "" } : null;
  }

  if (shape === "measureByGroup" && !fieldAt(steps, state.group)?.group) {
    const f = prefer(steps[last]?.fields ?? [], (x) => x.group);
    next.group = f ? { step: last, field: f.field } : null;
  }
  if (shape === "fields") next.fields = keptFields(steps, state.fields);
  return next;
}

// ── The picks the route takes ───────────────────────────────────────

/** A typed value as it is sent: spaces around a number are not part of it. */
export const sentValue = (type: ValueType, value: string) =>
  type === "number" ? value.trim() : value;

/**
 * The filter as the picks carry it, or null while it is unfinished: no
 * selector chosen, one that is gone from the dashboard or does not fit the
 * field, a field that can no longer be filtered, or a value that is empty or
 * not one of the field's type. Without `selectors` there is no dashboard to
 * ask, so a saved selector stands.
 */
function filterPick(
  { step, field, op, parameter, value }: FilterDraft,
  path: StepAnswer[],
  selectors: Selector[] | undefined,
): BuilderFilter | null {
  const found = fieldAt(path, { step, field });
  if (!found?.filter) return null;
  const type = found.valueType;
  if (parameter) {
    const stands =
      !selectors ||
      fittingSelectors(type, selectors).fits.some((s) => s.name === parameter);
    return stands ? { step, field, op, parameter } : null;
  }
  const sent = type && value ? sentValue(type, value) : "";
  if (!type || !sent || typedValueProblem(type, sent)) return null;
  return { step, field, op, value: sent };
}

/** Is a filter still to be completed or removed? */
export const isUnfinished = (
  state: BuildState,
  path: StepAnswer[] = [],
  selectors?: Selector[],
) => state.filters.some((f) => !filterPick(f, path, selectors));

/** Does a filter compare with a text the author, or the AI, typed? */
export const holdsTypedText = (
  { filters }: BuildState,
  path: StepAnswer[] = [],
) =>
  filters.some(
    (f) =>
      !!f.value &&
      !f.parameter &&
      fieldAt(path, { step: f.step, field: f.field })?.valueType === "text",
  );

const SORTS: Record<SortKey, BuilderSort> = {
  largest: { by: "measure", direction: "desc" },
  smallest: { by: "measure", direction: "asc" },
  az: { by: "group", direction: "asc" },
  za: { by: "group", direction: "desc" },
};

/**
 * The picks for the state, or null while something is still to choose. An
 * unfinished filter is left out, so the preview shows the unfiltered rows;
 * "Use this query" waits for it. `steps` gives each field its type, and
 * `selectors` are the dashboard's, absent where there is none.
 */
export function toPicks(
  state: BuildState,
  steps: StepAnswer[] = [],
  selectors?: Selector[],
): BuilderPicks | null {
  const { path } = state;
  if (!path) return null;
  const filters = state.filters
    .map((f) => filterPick(f, steps, selectors))
    .filter((f) => f !== null);
  const rows = state.rows ?? defaultRows(state.shape);
  const common = {
    path,
    ...(filters.length ? { filters } : {}),
  };
  const m = state.measure;
  const measure =
    m &&
    (m.fn === "count"
      ? ({ fn: "count", step: m.step } as const)
      : ({ fn: m.fn, step: m.step, field: m.field } as const));
  switch (state.shape) {
    case "path":
      return { ...common, shape: "path", rows };
    case "measure":
      return measure ? { ...common, shape: "measure", measure } : null;
    case "fields":
      return state.fields.length
        ? {
            ...common,
            shape: "fields",
            fields: state.fields,
            rows,
          }
        : null;
    case "measureByGroup":
      return measure && state.group
        ? {
            ...common,
            shape: "measureByGroup",
            measure,
            group: state.group,
            sort: SORTS[state.sort],
            rows,
          }
        : null;
  }
}

const sortKeyOf = (sort: BuilderSort | undefined): SortKey =>
  (Object.keys(SORTS) as SortKey[]).find(
    (k) => SORTS[k].by === sort?.by && SORTS[k].direction === sort.direction,
  ) ?? "largest";

const measureDraft = (
  m: Extract<BuilderPicks, { measure: unknown }>["measure"],
): MeasureDraft => ({
  fn: m.fn,
  step: m.step,
  field: m.fn === "count" ? "" : m.field,
});

/** The picks as the window's state (#2663): the reverse of `toPicks`. */
export function fromPicks(picks: BuilderPicks): BuildState {
  return {
    ...emptyState(),
    path: picks.path,
    shape: picks.shape,
    measure: "measure" in picks ? measureDraft(picks.measure) : null,
    group: "group" in picks ? picks.group : null,
    fields: "fields" in picks ? picks.fields : [],
    filters: (picks.filters ?? []).map((f) => ({
      ...f,
      parameter: f.parameter ?? "",
    })),
    sort: sortKeyOf(picks.sort),
    rows: picks.rows ?? null,
  };
}

/** Does the editor hold text the author typed, which a build would replace? */
export const holdsTypedQuery = (query: string, builtQuery: string | null) =>
  query.trim() !== "" && query !== builtQuery;
