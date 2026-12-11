/**
 * Connector descriptor — everything a connector IS, as plain data (#1897).
 *
 * The connector declares WHAT it needs (fields, their types and constraints);
 * NeoBoard decides HOW that looks. So a descriptor carries no layout, class
 * names, components or test ids, and it is JSON-serializable: the server can
 * hand it to the browser, which must never import a database driver.
 */

import { validateUri } from "./validate-uri";

/** One value a connector needs in its config bag. */
export interface ConnectorField {
  /** Key in the config bag. This is the STORED key — renaming it is a data migration. */
  key: string;
  /** Human-readable name. A unit belongs in `unit`, not here. */
  label: string;
  /**
   * `password` values are secrets — a descriptor may have several. They must
   * never be logged or sent back to a client.
   * `uri` values are validated against `protocols`.
   * `number` values are integers (no connector option needs a fraction yet).
   */
  type: "text" | "password" | "number" | "select" | "boolean" | "uri";
  /** `connection` = what it takes to connect; `advanced` = tuning with a sensible default. */
  group: "connection" | "advanced";
  required?: boolean;
  /** Example or default shown in an empty input. Never applied as a value. */
  placeholder?: string;
  description?: string;
  /** `select` only — required there. */
  options?: { label: string; value: string }[];
  /** `number` only — inclusive bounds. */
  min?: number;
  max?: number;
  /** `number` only — e.g. "ms". */
  unit?: string;
  /** `uri` only — required there. Accepted schemes WITH the colon, e.g. `["mydb:", "mydb+tls:"]`. */
  protocols?: string[];
}

/** A connector as pure data. `toDescriptor(plugin)` produces one from a plugin. */
export interface ConnectorDescriptor {
  /** Unique string identifier. Used in the database, URLs and API payloads. */
  type: string;
  /** Human-readable display name. */
  label: string;
  /** Grouping, and the fallback icon when `iconSvg` is absent. */
  category: "database" | "graph" | "api" | "file";
  /** Inline SVG markup, at most {@link MAX_ICON_SVG_BYTES}. Rendered as an image, never as DOM. */
  iconSvg?: string;
  /** Query-editor language key: "cypher", "sql", … Unknown or absent means plain text. */
  queryLanguage?: string;
  /** Does this connector return graph data (nodes and relationships)? */
  supportsGraphData?: boolean;
  /**
   * How the graph chart expands a node (#2061): a read query in this
   * connector's own language that returns the node's relationships and
   * neighbours as graph values, and the name of the parameter it reads the
   * node's id from — the `elementId` this connector gave the node. It runs as
   * written, the id bound as that parameter. Without it the graph chart offers
   * no Expand. Needs `supportsGraphData: true`.
   */
  graphExpansion?: { query: string; nodeIdParam: string };
  /** Does this connector support write queries? */
  supportsWrite?: boolean;
  /**
   * Does this connector write queries from picks (#1696)? Set by
   * `toDescriptor` when the plugin has a `queryBuilder`; the builder itself is
   * code and never leaves the server.
   */
  supportsQueryBuilder?: boolean;
  /** Every value the connector reads from its config bag. */
  fields: ConnectorField[];
}

/**
 * The one bag a connector is built from: `field.key → value`, as stored on the
 * connection. The connector reads its own keys and ignores the rest — NeoBoard
 * keeps settings of its own (the row cap) on the same stored config. By
 * contract it arrives validated against the descriptor ({@link validateConfig});
 * the API routes adopt that in #1901, so read it defensively until then.
 */
export type ConnectorConfig = Record<string, unknown>;

/** Largest `iconSvg` the registry accepts — it is inlined into every descriptor response. */
export const MAX_ICON_SVG_BYTES = 16 * 1024;

const DESCRIPTOR_KEYS = [
  "type",
  "label",
  "category",
  "iconSvg",
  "queryLanguage",
  "supportsGraphData",
  "supportsWrite",
] as const;

const FIELD_KEYS = [
  "key",
  "label",
  "type",
  "group",
  "required",
  "placeholder",
  "description",
  "min",
  "max",
  "unit",
] as const;

function pick<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

/**
 * The plain-data half of a plugin: no functions, safe to serialize and send to
 * the browser. Copies only the keys the contract declares, so nothing else an
 * author hung on the plugin object can ride along.
 */
export function toDescriptor(
  plugin: ConnectorDescriptor & { queryBuilder?: unknown },
): ConnectorDescriptor {
  const { graphExpansion } = plugin;
  return {
    ...pick(plugin, DESCRIPTOR_KEYS),
    ...(plugin.queryBuilder ? { supportsQueryBuilder: true } : {}),
    ...(graphExpansion && {
      graphExpansion: {
        query: graphExpansion.query,
        nodeIdParam: graphExpansion.nodeIdParam,
      },
    }),
    fields: plugin.fields.map((field) => ({
      ...pick(field, FIELD_KEYS),
      ...(field.options && {
        options: field.options.map(({ label, value }) => ({ label, value })),
      }),
      ...(field.protocols && { protocols: [...field.protocols] }),
    })),
  };
}

export interface ConfigValidation {
  /** The declared, non-empty values. Unknown keys are gone. */
  config: ConnectorConfig;
  /** `field.key → message`. Empty when the config is valid. */
  errors: Record<string, string>;
}

/** Why `value` is not acceptable for `field`, or `undefined` when it is. */
type FieldValidator = (
  field: ConnectorField,
  value: unknown,
) => string | undefined;

const textError: FieldValidator = ({ label }, value) =>
  typeof value === "string" ? undefined : `${label} must be text`;

const numberError: FieldValidator = ({ label, min, max }, value) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return `${label} must be a number`;
  }
  if (!Number.isInteger(value)) return `${label} must be a whole number`;
  if (min !== undefined && value < min) {
    return `${label} must be at least ${min}`;
  }
  if (max !== undefined && value > max) {
    return `${label} must be at most ${max}`;
  }
  return undefined;
};

const booleanError: FieldValidator = ({ label }, value) =>
  typeof value === "boolean" ? undefined : `${label} must be true or false`;

const selectError: FieldValidator = ({ label, options = [] }, value) => {
  const allowed = options.map((option) => option.value);
  return allowed.includes(value as string)
    ? undefined
    : `${label} must be one of: ${allowed.join(", ")}`;
};

/**
 * Substrings that make a query-parameter name a credential, matched against
 * the name lowercased with everything outside [a-z0-9] stripped, so
 * `sslpassword`, `authToken`, `x-api-key` and `pass+word` all hit while
 * `passfile`, `sslkey` and `sslmode` do not. `pass` is too short for a
 * substring match (`passfile`), so it is an exact match. A URI is stored and
 * returned to everyone who can see the connection, so a secret in its query is
 * refused like one in the userinfo (#2322). Every `uri` field routes through
 * `uriError`. app/src/lib/log-redact.ts keeps its own, wider list (cookie,
 * authorization, ...); a test there pins the shared core.
 * A fragment is refused outright: no driver reads one, so it can only carry
 * stray text or a secret.
 * Out of scope on purpose: `;` separators, value-only params, empty names and
 * full-width characters. Secrets inside `options` are not scanned either:
 * libpq `options` carries server settings (`-c search_path=...`), not
 * credentials, and no shipped driver authenticates from it. Scanning its value
 * would mean guessing, and would refuse legitimate settings; a deliberate
 * creator has other places to put a secret anyway.
 */
const URI_CREDENTIAL_FRAGMENTS = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "apikey",
  "privatekey",
];

const isCredentialParam = (name: string): boolean => {
  const normalised = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    normalised === "pass" ||
    URI_CREDENTIAL_FRAGMENTS.some((fragment) => normalised.includes(fragment))
  );
};

const uriError: FieldValidator = (field, value) => {
  if (typeof value !== "string") return textError(field, value);
  try {
    validateUri(value, field.protocols ?? []);
  } catch (error) {
    return (error as Error).message;
  }
  // Connectors take credentials from their own fields, so a password here
  // does nothing except sit in a text input, a cache key and any error that
  // quotes the URI. A bare username is a documented form and not a secret, so
  // it stays accepted (#1303).
  const url = new URL(value);
  if (url.hash) return "A connection URI cannot have a # part.";
  const hasQuerySecret = [...url.searchParams.keys()].some(isCredentialParam);
  return url.password || hasQuerySecret
    ? "Do not put a credential in the URI — use the connection's credential fields."
    : undefined;
};

/** One validator per field type; a type missing here is validated as text. */
const VALIDATORS: Record<ConnectorField["type"], FieldValidator> = {
  text: textError,
  password: textError,
  number: numberError,
  boolean: booleanError,
  select: selectError,
  uri: uriError,
};

const requiredError = (field: ConnectorField): string | undefined =>
  field.required ? `${field.label} is required` : undefined;

/** Absent, for a config value: not there, or left blank. `0` and `false` are answers. */
const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || value === "";

/**
 * Validate a config bag against a descriptor. Pure: same input, same output,
 * nothing thrown, nothing logged, the input untouched. An error message names
 * the field and the rule, never the value — a value may be a secret.
 *
 * Unknown keys are stripped rather than rejected, so a config written by a
 * newer or older version of a connector still loads.
 */
export function validateConfig(
  descriptor: ConnectorDescriptor,
  config: ConnectorConfig,
): ConfigValidation {
  const out: ConfigValidation = { config: {}, errors: {} };
  for (const field of descriptor.fields) {
    const value = config[field.key];
    const error = isEmpty(value)
      ? requiredError(field)
      : (VALIDATORS[field.type] ?? textError)(field, value);
    if (error) out.errors[field.key] = error;
    else if (!isEmpty(value)) out.config[field.key] = value;
  }
  return out;
}
