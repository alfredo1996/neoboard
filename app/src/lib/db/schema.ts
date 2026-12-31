import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import type { AdapterAccountType } from "@auth/core/adapters";

// ─── Auth.js tables ──────────────────────────────────────────────────

export const userRoleEnum = pgEnum("user_role", ["admin", "creator", "reader"]);

export const users = pgTable(
  "user",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    name: text("name"),
    email: text("email").notNull(),
    emailVerified: timestamp("emailVerified", { mode: "date" }),
    image: text("image"),
    passwordHash: text("passwordHash"),
    role: userRoleEnum("role").default("creator").notNull(),
    canWrite: boolean("can_write").notNull().default(true),
    /** Admins always manage MCP tools; a creator only when an admin allows it (#2419). */
    canManageTools: boolean("can_manage_tools").notNull().default(false),
    forcePasswordChange: boolean("force_password_change")
      .notNull()
      .default(false),
    passwordChangedAt: timestamp("passwordChangedAt", { mode: "date" }),
    disabledAt: timestamp("disabledAt", { mode: "date" }),
    lastLoginAt: timestamp("lastLoginAt", { mode: "date" }),
    createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    tenantId: text("tenant_id").notNull().default("default"),
  },
  (table) => [
    unique("user_email_tenant_unique").on(table.email, table.tenantId),
    // Target of the composite foreign keys below: a row in another table can
    // only reference a user in its own tenant. Also the index that leads on
    // tenant_id — user_email_tenant_unique leads on email (#1646).
    unique("user_tenant_id_unique").on(table.tenantId, table.id),
    // Emails are stored lowercased and trimmed, so the unique above is
    // case-insensitive in effect and a write path that skips emailSchema
    // fails loudly (#2001). regexp_replace, not trim(): trim() strips only
    // spaces, while the app's JS trim() also strips tabs and line breaks.
    check(
      "user_email_normalized",
      sql`${table.email} = lower(regexp_replace(${table.email}, '^\\s+|\\s+$', '', 'g'))`,
    ),
  ],
);

export const accounts = pgTable(
  "account",
  {
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccountType>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("providerAccountId").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (account) => [
    {
      compoundKey: primaryKey({
        columns: [account.provider, account.providerAccountId],
      }),
    },
  ],
);

export const sessions = pgTable("session", {
  sessionToken: text("sessionToken").primaryKey(),
  userId: text("userId")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date" }).notNull(),
});

export const verificationTokens = pgTable(
  "verificationToken",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (vt) => [
    {
      compositePk: primaryKey({
        columns: [vt.identifier, vt.token],
      }),
    },
  ],
);

// Sessions ended by sign-out (#2138). Every session read re-sets the cookie,
// so a read in flight at sign-out puts the token back; the jwt callback
// refuses a token whose sid is listed here.
export const revokedSessions = pgTable(
  "revoked_session",
  {
    tenantId: text("tenant_id").notNull(),
    sid: text("sid").notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.sid] })],
);

// ─── Application tables ──────────────────────────────────────────────

// Connection type is a plain text column (#1121): the accepted set is the
// connector registry (built-in + registry-supplied), validated at the API
// layer via schemas.ts — not a fixed DB enum.

export const connectionVisibilityEnum = pgEnum("connection_visibility", [
  "private",
  "shared",
]);

export const connections = pgTable(
  "connection",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("userId").notNull(),
    tenantId: text("tenant_id").notNull().default("default"),
    name: text("name").notNull(),
    type: text("type").notNull(),
    configEncrypted: text("configEncrypted").notNull(),
    /**
     * Secret-free `scheme://host:port / database` for the Connections list
     * (#2265), derived by the SDK when the config is saved so listing never
     * decrypts. Null for a row saved before it existed, or a connector with no
     * URI field.
     */
    displayAddress: text("display_address"),
    /** When true, widget editors can override the connection's default database per-card. */
    allowPerCardDb: boolean("allow_per_card_db").notNull().default(true),
    /**
     * Connection sharing model (#901): "private" = owner + admins only;
     * "shared" = every user in the tenant may query it and build dashboards
     * on it. Credentials are never exposed either way; editing stays
     * owner/admin-only.
     */
    visibility: connectionVisibilityEnum("visibility")
      .notNull()
      .default("private"),
    createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.userId],
      foreignColumns: [users.tenantId, users.id],
      name: "connection_tenant_user_fk",
    }).onDelete("cascade"),
    // The target of the composite FKs that tie a row to its connection and
    // tenant together (#2415, as dashboard_tenant_id_unique is, #1646).
    unique("connection_tenant_id_unique").on(table.tenantId, table.id),
  ],
);

export const dashboards = pgTable(
  "dashboard",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("userId").notNull(),
    tenantId: text("tenant_id").notNull().default("default"),
    name: text("name").notNull(),
    description: text("description"),
    /** Labels the list filters by; a property of the dashboard, the same for everyone (#1692). */
    tags: text("tags").array().notNull().default([]),
    layoutJson: jsonb("layoutJson")
      .$type<DashboardLayoutV2>()
      .default({
        version: 2,
        pages: [{ id: "page-1", title: "Page 1", widgets: [], gridLayout: [] }],
      }),
    /** Optimistic locking counter — incremented on every PUT. Clients must
     *  send the current version; a mismatch returns 409 Conflict. */
    version: integer("version").notNull().default(1),
    isPublic: boolean("isPublic").default(false),
    createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    // Stays a single-column reference: a composite (tenant_id, updated_by) FK
    // with ON DELETE SET NULL would null tenant_id too, which is NOT NULL.
    // Cross-tenant here is still prevented by the route guard (#1646).
    updatedBy: text("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    // Target of dashboard_share's composite FK, and the leading-tenant_id index.
    unique("dashboard_tenant_id_unique").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.userId],
      foreignColumns: [users.tenantId, users.id],
      name: "dashboard_tenant_user_fk",
    }).onDelete("cascade"),
  ],
);

export const shareRoleEnum = pgEnum("share_role", ["viewer", "editor"]);

export const dashboardShares = pgTable(
  "dashboard_share",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    dashboardId: text("dashboardId").notNull(),
    userId: text("userId").notNull(),
    tenantId: text("tenant_id").notNull().default("default"),
    role: shareRoleEnum("role").notNull(),
    createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.dashboardId],
      foreignColumns: [dashboards.tenantId, dashboards.id],
      name: "dashboard_share_tenant_dashboard_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.userId],
      foreignColumns: [users.tenantId, users.id],
      name: "dashboard_share_tenant_user_fk",
    }).onDelete("cascade"),
    index("dashboard_share_tenant_user_idx").on(table.tenantId, table.userId),
    // One share per user per dashboard; the share POST upserts on it (#2259).
    unique("dashboard_share_tenant_dashboard_user_unique").on(
      table.tenantId,
      table.dashboardId,
      table.userId,
    ),
  ],
);

export const widgetTemplates = pgTable(
  "widget_template",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    name: text("name").notNull(),
    description: text("description"),
    tags: text("tags").array().default([]),
    chartType: text("chartType").notNull(),
    /**
     * The connector a template's query is written for, or NULL when it needs
     * none — a markdown or iframe widget has no connection, and #1900 made
     * that absence explicit. A NULL template is offered on every connection;
     * before, such widgets were stored against a hardcoded connector and were
     * only ever offered there.
     */
    connectorType: text("connectorType"),
    /** Optional binding to a specific connection. Nullable — templates work without it. */
    connectionId: text("connectionId"),
    query: text("query").notNull().default(""),
    params: jsonb("params").$type<Record<string, unknown>>(),
    settings: jsonb("settings").$type<Record<string, unknown>>(),
    /** Base64 data-URI PNG preview of the chart, captured on save */
    previewImageUrl: text("previewImageUrl"),
    createdBy: text("createdBy").notNull(),
    tenantId: text("tenant_id").notNull().default("default"),
    createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.createdBy],
      foreignColumns: [users.tenantId, users.id],
      name: "widget_template_tenant_created_by_fk",
    }).onDelete("cascade"),
    index("widget_template_tenant_id_idx").on(table.tenantId, table.id),
  ],
);

/** What one `$param_` name of a tool is: its type and the line the agent reads. */
export interface McpToolParam {
  type: "text" | "number" | "boolean";
  description?: string;
}

/**
 * A saved query published as an MCP tool `saved_<slug>` (#2419). Its own
 * record: one template can back several tools. The query text is always the
 * template's; the tool stores only where it runs and how its parameters read.
 */
export const mcpTools = pgTable(
  "mcp_tool",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    /** The tool's name without the `saved_` prefix. */
    slug: text("slug").notNull(),
    description: text("description").notNull(),
    templateId: text("template_id")
      .notNull()
      .references(() => widgetTemplates.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    /** NULL: the connection's own default database. */
    database: text("database"),
    /** Keyed by `$param_` name; a name missing here is a text parameter. */
    params: jsonb("params")
      .$type<Record<string, McpToolParam>>()
      .notNull()
      .default({}),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: text("created_by"),
    createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.connectionId],
      foreignColumns: [connections.tenantId, connections.id],
      name: "mcp_tool_tenant_connection_fk",
    }).onDelete("cascade"),
    unique("mcp_tool_tenant_slug_unique").on(table.tenantId, table.slug),
    index("mcp_tool_template_idx").on(table.templateId),
  ],
);
export type McpTool = typeof mcpTools.$inferSelect;

export type WidgetTemplate = typeof widgetTemplates.$inferSelect;
export type NewWidgetTemplate = typeof widgetTemplates.$inferInsert;

export const apiKeys = pgTable(
  "api_key",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("userId").notNull(),
    tenantId: text("tenant_id").notNull().default("default"),
    keyHash: text("key_hash").notNull().unique(),
    /**
     * Non-secret display prefix captured at creation (e.g. "nb_1a2b3c4d").
     * Lets the key list correlate a row with a token seen in logs without
     * ever storing the full secret. Nullable for keys created before #1038.
     */
    keyPrefix: text("key_prefix"),
    name: text("name").notNull(),
    lastUsedAt: timestamp("last_used_at", { mode: "date" }),
    expiresAt: timestamp("expires_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.userId],
      foreignColumns: [users.tenantId, users.id],
      name: "api_key_tenant_user_fk",
    }).onDelete("cascade"),
    index("api_key_tenant_id_idx").on(table.tenantId, table.id),
  ],
);

export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;

// ─── Types ───────────────────────────────────────────────────────────

export type UserRole = "admin" | "creator" | "reader";

/** V2 layout — the canonical format stored and used at runtime. */
export interface DashboardPage {
  id: string;
  title: string;
  widgets: DashboardWidget[];
  gridLayout: GridLayoutItem[];
}

export interface DashboardSettings {
  autoRefresh?: boolean;
  refreshIntervalSeconds?: number;
  /**
   * BCP 47 tag the dashboard's numbers and dates are written in (#2483), for
   * every reader. Unset reads as English (US).
   */
  locale?: string;
}

export interface DashboardLayoutV2 {
  version: 2;
  pages: DashboardPage[];
  settings?: DashboardSettings;
}

/**
 * Legacy v1 layout (flat widgets/gridLayout). Only used for migration;
 * never written back to the DB in this form.
 */
export interface DashboardLayoutV1 {
  widgets: DashboardWidget[];
  gridLayout: GridLayoutItem[];
}

/** Union accepted on load; always normalised to V2 before use. */
export type DashboardLayout = DashboardLayoutV2 | DashboardLayoutV1;

export interface DashboardWidget {
  id: string;
  chartType: string;
  connectionId: string;
  query: string;
  params?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  /** Per-card database override. When set, queries run against this database
   *  instead of the connection's default. Only effective when the connection
   *  has allowPerCardDb=true. */
  database?: string;
  /** When true, this widget is allowed to execute write queries. The server
   *  requires user.canWrite, and for a stored widget other than a form, this. */
  allowWrites?: boolean;
  /** ID of the Widget Library template this widget was created from. */
  templateId?: string;
  /** ISO timestamp of the template snapshot at apply-time (= template.updatedAt). */
  templateSyncedAt?: string;
}

export interface GridLayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ClickActionRule {
  id: string;
  /** For tables: which column triggers this rule. */
  triggerColumn?: string;
  /** For tables: the column of the clicked row the parameter takes. Unset = the clicked cell. */
  valueColumn?: string;
  type: "set-parameter" | "navigate-to-page" | "set-parameter-and-navigate";
  parameterMapping?: {
    parameterName: string;
    sourceField: string;
  };
  targetPageId?: string;
}

// StylingRule, StylingConfig, StylingOperator — single source of truth in component package.
// Re-exported here so app/ code can import from "@/lib/db/schema" without breaking existing imports.
// Use direct chart path to avoid pulling in the full component barrel (breaks Vitest resolution).
export type {
  StylingRule,
  StylingConfig,
  StylingOperator,
} from "@neoboard/components/charts";

export interface ClickAction {
  type: "set-parameter" | "navigate-to-page" | "set-parameter-and-navigate";
  parameterMapping?: {
    parameterName: string;
    sourceField: string;
  };
  targetPageId?: string;
  /** Restrict which table columns are clickable. Empty/undefined = all columns (legacy, no rules). */
  clickableColumns?: string[];
  /** Multi-rule support. When present, each rule is evaluated independently. */
  rules?: ClickActionRule[];
}

// ─── Enterprise tables ──────────────────────────────────────────────

export const ssoProtocolEnum = pgEnum("sso_protocol", ["oidc"]);

/**
 * Claim-mapping configuration for an SSO provider.
 * Maps an IdP claim (e.g. "groups") to NeoBoard roles based on claim values.
 */
export interface SsoClaimMapping {
  /** The IdP claim key to inspect (e.g. "groups", "roles", "realm_access.roles"). */
  claimKey: string;
  /** Claim value that maps to the admin role. */
  adminValue?: string;
  /** Claim value that maps to the creator role. */
  creatorValue?: string;
  /** Claim value that maps to the reader role. */
  readerValue?: string;
}

export const ssoProviders = pgTable(
  "sso_provider",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    name: text("name").notNull(),
    protocol: ssoProtocolEnum("protocol").notNull().default("oidc"),
    issuer: text("issuer").notNull(),
    clientId: text("client_id").notNull(),
    /** Encrypted with AES-256-GCM (same scheme as connection credentials). */
    clientSecretEncrypted: text("client_secret_encrypted").notNull(),
    scopes: text("scopes").notNull().default("openid profile email"),
    claimMappings: jsonb("claim_mappings").$type<SsoClaimMapping>(),
    autoProvision: boolean("auto_provision").notNull().default(true),
    defaultRole: userRoleEnum("default_role").notNull().default("creator"),
    enforceSso: boolean("enforce_sso").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow(),
  },
  (table) => [
    unique("sso_provider_tenant_issuer_unique").on(
      table.tenantId,
      table.issuer,
    ),
  ],
);

// ─── Ontology terms (#2415) ─────────────────────────────────────────

/**
 * What a creator said about a term of a connection's data model: its display
 * name, description and whether it is hidden. The structure itself is never
 * stored; a row exists only once someone describes or hides a term, and is
 * matched to the live structure by (kind, key, parent_key) on every read.
 * `parent_key` is '' for none, never NULL, so the unique key holds for every
 * row. Orphaned (the connection no longer reports the term) is worked out at
 * read time.
 */
export const ontologyTerms = pgTable(
  "ontology_term",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    connectionId: text("connection_id").notNull(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    parentKey: text("parent_key").notNull().default(""),
    displayName: text("display_name").notNull().default(""),
    description: text("description").notNull().default(""),
    hidden: boolean("hidden").notNull().default(false),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.connectionId],
      foreignColumns: [connections.tenantId, connections.id],
      name: "ontology_term_tenant_connection_fk",
    }).onDelete("cascade"),
    unique("ontology_term_tenant_connection_term_unique").on(
      table.tenantId,
      table.connectionId,
      table.kind,
      table.key,
      table.parentKey,
    ),
  ],
);

// ─── Ontology concepts (#2484) ──────────────────────────────────────

/**
 * A concept links one thing across connections (Customer). It names a
 * dashboard parameter; each of its sides says which entity and key property
 * on a connection hold that thing's key. Name and parameter are unique per
 * tenant.
 */
export const ontologyConcepts = pgTable(
  "ontology_concept",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    name: text("name").notNull(),
    parameter: text("parameter").notNull(),
    description: text("description").notNull().default(""),
  },
  (table) => [
    unique("ontology_concept_tenant_id_unique").on(table.tenantId, table.id),
    unique("ontology_concept_tenant_name_unique").on(
      table.tenantId,
      table.name,
    ),
    unique("ontology_concept_tenant_parameter_unique").on(
      table.tenantId,
      table.parameter,
    ),
  ],
);

/**
 * One side of a concept: an entity and a key property of a connection, named
 * by the term keys the connector reports (opaque strings). A concept may have
 * several sides on one connection, so the unique key takes the entity and the
 * property too. Whether the terms still exist is worked out at read time.
 */
export const ontologyConceptSides = pgTable(
  "ontology_concept_side",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    conceptId: text("concept_id").notNull(),
    connectionId: text("connection_id").notNull(),
    entityKey: text("entity_key").notNull(),
    keyPropertyKey: text("key_property_key").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.conceptId],
      foreignColumns: [ontologyConcepts.tenantId, ontologyConcepts.id],
      name: "ontology_concept_side_tenant_concept_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.connectionId],
      foreignColumns: [connections.tenantId, connections.id],
      name: "ontology_concept_side_tenant_connection_fk",
    }).onDelete("cascade"),
    // A connection delete cascades by (tenant_id, connection_id) (#2534).
    index("ontology_concept_side_tenant_connection_idx").on(
      table.tenantId,
      table.connectionId,
    ),
    unique("ontology_concept_side_unique").on(
      table.tenantId,
      table.conceptId,
      table.connectionId,
      table.entityKey,
      table.keyPropertyKey,
    ),
  ],
);

// ─── Audit log ──────────────────────────────────────────────────────

export const auditLogs = pgTable(
  "audit_log",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    // Single-column on purpose: ON DELETE SET NULL on a composite FK would null
    // tenant_id as well (#1646). Audit rows are written with the session's
    // tenant and never re-pointed.
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    details: jsonb("details").$type<Record<string, unknown>>(),
    ipAddress: text("ip_address"),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow(),
  },
  (table) => [
    // Append-only and read newest-first per tenant: ORDER BY created_at DESC.
    index("audit_log_tenant_created_idx").on(
      table.tenantId,
      table.createdAt.desc(),
    ),
  ],
);

export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;

// ─── Settings (#2416) ───────────────────────────────────────────────
// Runtime policy an admin sets live. The keys are a fixed list (see
// lib/settings/core.ts), so no secret can live here.

export const settings = pgTable(
  "settings",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    // Single-column FK on purpose (see auditLogs): SET NULL must not null tenant_id.
    updatedBy: text("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow(),
  },
  (table) => [
    unique("settings_tenant_key_unique").on(table.tenantId, table.key),
  ],
);

// ─── Inferred types ──────────────────────────────────────────────────

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Connection = typeof connections.$inferSelect;
export type OntologyTermRow = typeof ontologyTerms.$inferSelect;
export type OntologyConceptRow = typeof ontologyConcepts.$inferSelect;
export type NewConnection = typeof connections.$inferInsert;
export type Dashboard = typeof dashboards.$inferSelect;
export type NewDashboard = typeof dashboards.$inferInsert;
export type DashboardShare = typeof dashboardShares.$inferSelect;
export type NewDashboardShare = typeof dashboardShares.$inferInsert;
export type SsoProvider = typeof ssoProviders.$inferSelect;
export type NewSsoProvider = typeof ssoProviders.$inferInsert;

/**
 * The tenant's one language-model provider (#2417). `credentialsEncrypted`
 * holds the API key under the same AES-256-GCM scheme as connection
 * credentials; null means no key (a local server). Several providers per
 * tenant would be an additive migration (drop the unique).
 */
export const modelProviders = pgTable(
  "model_provider",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().default("default"),
    kind: text("kind").$type<"anthropic" | "openai-compatible">().notNull(),
    baseUrl: text("base_url"),
    credentialsEncrypted: text("credentials_encrypted"),
    model: text("model").notNull(),
    // The models an admin ticked for the chat, the first the default (#2854).
    // Empty: the typed `model` only.
    models: jsonb("models")
      .$type<{ id: string; name?: string }[]>()
      .notNull()
      .default([]),
    // The admin's switch (#2852): rows of a result may be sent to the provider.
    allowSummaries: boolean("allow_summaries").notNull().default(false),
    updatedBy: text("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow(),
  },
  (table) => [unique("model_provider_tenant_unique").on(table.tenantId)],
);
