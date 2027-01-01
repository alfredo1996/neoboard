/**
 * NeoBoard OpenAPI 3.0 Specification
 *
 * Static spec covering all public API routes. Kept in sync manually.
 * Served at GET /api/openapi.json.
 */

import { PRODUCT_NAME, PRODUCT_PITCH } from "@/lib/branding";
import { DEFAULT_MAX_ROWS } from "@/lib/query/query-executor";
import { MAX_TAGS, MAX_TAG_LENGTH } from "@/lib/dashboard/dashboard-tags";
import { API_ERROR_CODES } from "./api-response";
import { MAX_ROWS_BOUNDS } from "@/lib/connector/connection-form";
import { DEAD_CONNECTOR_TTL_MS } from "@/lib/query/middleware/dead-connector";
import { SCHEDULER_DEFAULTS } from "@/lib/query/scheduler-config";
import { PROXY_BODY_LIMIT_BYTES } from "./api-utils";
import { basePath } from "@/lib/base-path";

// ---------------------------------------------------------------------------
// Helpers to reduce structural repetition in path definitions
// ---------------------------------------------------------------------------

/** JSON request body pointing to a $ref schema */
function jsonBody(schemaRef: string) {
  return {
    required: true as const,
    content: { "application/json": { schema: { $ref: schemaRef } } },
  };
}

/**
 * The body every handler sends (#1961): `apiSuccess` and `apiList` wrap each
 * payload as `{ data, error: null, meta }`. `data` is a schema, or a $ref to one.
 */
const TAGS_SCHEMA = {
  type: "array",
  maxItems: MAX_TAGS,
  items: { type: "string", maxLength: MAX_TAG_LENGTH },
} as const;
const NULLABLE_META = { type: "object", nullable: true } as const;

function envelope(data: string | object, meta: object = NULLABLE_META) {
  return {
    type: "object" as const,
    required: ["data", "error", "meta"],
    properties: {
      data: typeof data === "string" ? { $ref: data } : data,
      error: {
        type: "object" as const,
        nullable: true,
        description: "Always null on success.",
      },
      meta,
    },
  };
}

/** A success response: `data` is the payload, in the envelope. */
function jsonResponse(description: string, data: string | object) {
  return {
    description,
    content: { "application/json": { schema: envelope(data) } },
  };
}

/** One refusal of the Describe route, in its own words (#2418). */
function describeRefusal(description: string) {
  return bodyResponse(description, {
    $ref: "#/components/schemas/ErrorResponse",
  });
}

/** A response whose schema already describes the whole body. */
function bodyResponse(description: string, schema: object) {
  return {
    description,
    content: { "application/json": { schema } },
  };
}

/**
 * Paginated list JSON response (#908): the item array in the envelope, with
 * the pagination meta that `apiList()` sends, so Swagger UI shows
 * meta.total / meta.limit / meta.offset and generated clients can page.
 */
function paginatedResponse(description: string, itemSchemaRef: string) {
  return {
    description,
    content: {
      "application/json": {
        schema: envelope(
          { type: "array" as const, items: { $ref: itemSchemaRef } },
          { $ref: "#/components/schemas/PaginationMeta" },
        ),
      },
    },
  };
}

/** Standard limit + offset parameter references, shared by all list GETs. */
const PAGINATION_PARAMS = [
  { $ref: "#/components/parameters/LimitParam" },
  { $ref: "#/components/parameters/OffsetParam" },
] as const;

/** Seconds to wait before retrying: a hint, to use as a minimum. */
const RETRY_AFTER = {
  schema: { type: "integer" as const },
  description: "Seconds to wait before retrying, as a minimum.",
};

// Shorthand aliases for common $ref responses
const R = {
  unauthorized: { $ref: "#/components/responses/Unauthorized" },
  forbidden: { $ref: "#/components/responses/Forbidden" },
  notFound: { $ref: "#/components/responses/NotFound" },
  badRequest: { $ref: "#/components/responses/BadRequest" },
  serverError: { $ref: "#/components/responses/ServerError" },
  deleteSuccess: { $ref: "#/components/responses/DeleteSuccess" },
  tooLarge: { $ref: "#/components/responses/PayloadTooLarge" },
  queryTimeout: { $ref: "#/components/responses/QueryTimeout" },
  busy: { $ref: "#/components/responses/ServiceUnavailable" },
  connectorDown: { $ref: "#/components/responses/ConnectorUnavailable" },
  queryError: { $ref: "#/components/responses/QueryError" },
} as const;

/** A new password, as every route that sets one validates it (newPasswordSchema). */
const NEW_PASSWORD = {
  type: "string" as const,
  minLength: 8,
  format: "password",
  description:
    "At least 8 characters, with at least one ASCII letter (A-Z or a-z) and one digit (0-9). Only the first 72 UTF-8 bytes are significant.",
};

/** Sessions a password change ends, as the jwt callback judges it. */
const ENDS_SESSIONS =
  "Ends the user's sessions, except one refreshed in the 30 seconds before the change; their API keys keep working.";

/** The query operations' header parameters (#1966). */
const REQUEST_ID_HEADER = { $ref: "#/components/parameters/RequestIdHeader" };

const SPEC = {
  openapi: "3.0.3",
  info: {
    title: `${PRODUCT_NAME} API`,
    version: "1.0.0",
    description:
      `REST API for ${PRODUCT_NAME} — ${PRODUCT_PITCH}. ` +
      "Authenticate via session cookie (browser) or Bearer API key (programmatic access).",
    contact: {
      name: PRODUCT_NAME,
      url: "https://github.com/alfredo1996/neoboard",
    },
  },
  servers: [{ url: basePath(), description: "Current server" }],
  security: [{ CookieAuth: [] }, { BearerAuth: [] }],
  tags: [
    { name: "Connections", description: "Database connector management" },
    { name: "Dashboards", description: "Dashboard CRUD and sharing" },
    { name: "Query", description: "Query execution" },
    {
      name: "Users",
      description:
        "User management (admin only), and the caller's own profile and password",
    },
    {
      name: "Widget Templates",
      description: "Reusable widget template library",
    },
    { name: "API Keys", description: "Programmatic API key management" },
    { name: "MCP", description: "Model Context Protocol server for agents" },
    {
      name: "Tools",
      description: "Saved queries published as read-only MCP tools",
    },
  ],
  paths: {
    // ── Connections ────────────────────────────────────────────────────
    "/api/connections": {
      get: {
        tags: ["Connections"],
        summary: "List connections",
        description:
          "Admins get every connection in the tenant; everyone else gets their own plus the tenant's shared ones.",
        parameters: [...PAGINATION_PARAMS],
        responses: {
          200: paginatedResponse(
            "Paginated list of connections (credentials excluded)",
            "#/components/schemas/ConnectionListItem",
          ),
          401: R.unauthorized,
        },
      },
      post: {
        tags: ["Connections"],
        summary: "Create connection",
        description:
          "Creates a connection, private to its owner. Credentials are encrypted at rest. Readers are refused (403).",
        requestBody: jsonBody("#/components/schemas/CreateConnectionRequest"),
        responses: {
          201: jsonResponse(
            "Connection created",
            "#/components/schemas/ConnectionCreated",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
        },
      },
    },
    "/api/connections/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Connections"],
        summary: "Get connection",
        description:
          "Returns connection metadata plus its config: the connector's declared non-secret fields that are set, and `maxRows` " +
          "when one is stored. It never includes a `password`-typed field or an undeclared key, and it leaves config out when " +
          "the stored config cannot be decrypted or the connector is no longer installed. Owner, tenant-shared, or admin access required.",
        responses: {
          200: jsonResponse(
            "Connection detail",
            "#/components/schemas/ConnectionDetail",
          ),
          401: R.unauthorized,
          404: R.notFound,
        },
      },
      patch: {
        tags: ["Connections"],
        summary: "Update connection",
        description:
          "Updates the name, config or visibility of a connection the caller owns. Another user's connection is 404, admins " +
          "included. Readers are refused (403), and only an admin may change visibility (403 otherwise). A sent config " +
          "replaces the stored one, except that a `password`-typed field left blank or out keeps its stored value. If the stored " +
          "config cannot be decrypted there is nothing to keep, and a required secret left blank answers 400.",
        requestBody: jsonBody("#/components/schemas/UpdateConnectionRequest"),
        responses: {
          200: jsonResponse(
            "Updated connection summary",
            "#/components/schemas/ConnectionSummary",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: R.tooLarge,
        },
      },
      delete: {
        tags: ["Connections"],
        summary: "Delete connection",
        description:
          "Admins may delete any connection in the tenant; everyone else only their own. Readers are refused (403). A " +
          "connection the caller cannot delete, or an id with no connection, answers 404 before any usage check. Unless " +
          "`force` is `true`, a connection still used by widgets answers 409.",
        parameters: [
          {
            name: "force",
            in: "query",
            required: false,
            schema: { type: "boolean", default: false },
            description:
              "`true` deletes even while widgets still use the connection. Any other value counts as false.",
          },
        ],
        responses: {
          200: jsonResponse(
            "Connection deleted",
            "#/components/schemas/DeletedResult",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          409: bodyResponse(
            "In use by widgets and `force` is not `true`: `error.details.usage` is a ConnectionUsage.",
            { $ref: "#/components/schemas/ErrorResponse" },
          ),
        },
      },
    },
    "/api/connections/{id}/test": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      post: {
        tags: ["Connections"],
        summary: "Test saved connection",
        description:
          "Tests connectivity using the stored (encrypted) credentials. The owner may test a connection, and an admin any " +
          "connection in the tenant; anyone else gets 404, a tenant-shared connection included. A failed test still answers " +
          "200, with `success: false`. The probe takes a slot on the connection's scheduler, so its only 503 comes " +
          "from that queue (`queue_timeout` with `Retry-After: 5`, or `queue_full` with `Retry-After: 2`): a probe is never shed, and a " +
          "connector failure is a verdict, not an error status.",
        parameters: [
          {
            name: "x-query-priority",
            in: "header",
            required: false,
            schema: { type: "string" },
            description:
              '`2` queues the probe at load priority, as "Test all" does; any other value, `3` included, is interactive ' +
              "(priority 1), so a probe is never shed.",
          },
        ],
        responses: {
          200: jsonResponse(
            "Test result",
            "#/components/schemas/ConnectionTestResult",
          ),
          401: R.unauthorized,
          403: bodyResponse("A session that must change its password first.", {
            $ref: "#/components/schemas/ErrorResponse",
          }),
          404: R.notFound,
          500: R.serverError,
          503: R.busy,
        },
      },
    },
    "/api/connections/test-inline": {
      post: {
        tags: ["Connections"],
        summary: "Test inline credentials",
        description:
          "Tests connectivity with a config sent in the request body; nothing is saved. Readers are refused (403). The config " +
          "is validated before any probe runs: a config the connector's descriptor rejects, as a save rejects it, is a 400 " +
          "with `error.details.fields`; a bad `maxRows` or an unknown `type` is a 400 from the body check, without " +
          "`fields`. A failed test still answers 200, with `success: false`.",
        requestBody: jsonBody("#/components/schemas/TestInlineRequest"),
        responses: {
          200: jsonResponse(
            "Test result",
            "#/components/schemas/ConnectionTestResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/connections/{id}/schema": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Connections"],
        summary: "Get database schema",
        description:
          "Introspects the connection's database. Readable by the owner and, for a tenant-shared connection, by anyone in " +
          "the tenant; there is no admin override (404). `data` is null when the connection's connector has no schema " +
          "introspection or is no longer installed. Stored credentials that cannot be decrypted, or a failed introspection, " +
          "answer 500; a connector that classifies its error answers 502 for a network or credentials failure, 504 for a " +
          "timeout, or 503 (`Retry-After: 3`, `transient`) for another transient one. There is no scheduler queue here.",
        responses: {
          200: jsonResponse(
            "Schema information",
            "#/components/schemas/DatabaseSchema",
          ),
          401: R.unauthorized,
          404: R.notFound,
          503: R.busy,
          500: R.serverError,
          502: R.connectorDown,
          504: R.queryTimeout,
        },
      },
    },
    "/api/connections/{id}/ontology": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Connections"],
        summary: "Get a connection's terms",
        description:
          "The data model the connection's connector reports (entities, relationships and properties), each with the display name, " +
          "description and hidden flag a creator has saved. Anyone who can use the connection reads it: the owner, anyone in the " +
          "tenant for a shared connection, and an admin. A stored term the connection no longer reports comes back with " +
          "`orphaned: true`; nothing is written by a read. `terms` is empty when the connector describes no structure. A failed " +
          "introspection answers as the schema route does.",
        responses: {
          200: jsonResponse("The terms", "#/components/schemas/OntologyTerms"),
          401: R.unauthorized,
          404: R.notFound,
          503: R.busy,
          500: R.serverError,
          502: R.connectorDown,
          504: R.queryTimeout,
        },
      },
      put: {
        tags: ["Connections"],
        summary: "Describe or hide a connection's terms",
        description:
          "Saves display name, description and hidden for the terms in the body, changing only the fields sent. Creators and admins " +
          "who can use the connection; readers are refused (403). Every `kind`, `key` and `parentKey` must be a term the connection " +
          "reports now (400), unless the term is sent with `remove: true`, which deletes its stored meaning (how an orphaned term goes). " +
          "Names are limited to 200 characters and descriptions to 2,000, and are stored and shown as text. A term left with an empty " +
          "name, an empty description and `hidden: false` has its stored row removed. Returns the terms as GET does.",
        requestBody: jsonBody("#/components/schemas/OntologyTermsRequest"),
        responses: {
          200: jsonResponse("The terms", "#/components/schemas/OntologyTerms"),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          503: R.busy,
          500: R.serverError,
          502: R.connectorDown,
          504: R.queryTimeout,
        },
      },
    },
    "/api/ontology/export": {
      get: {
        tags: ["Connections"],
        summary: "Export the model",
        description:
          "The whole Model as one file (#2510): the terms someone described, for every connection the caller can use, each connection by " +
          "id and name, and the concepts with only their sides on those connections (a concept left with none is out, except for an admin). " +
          "Never the structure, a connection's settings or credentials, or a tenant id.",
        responses: {
          200: jsonResponse(
            "The ontology file",
            "#/components/schemas/OntologyFile",
          ),
          401: R.unauthorized,
          500: R.serverError,
        },
      },
    },
    "/api/ontology/import": {
      post: {
        tags: ["Connections"],
        summary: "Preview or apply an ontology import",
        description:
          "Creators and admins who can use every mapped connection (403 otherwise; readers too). `connectionMapping` pairs each " +
          "connection id in the file with a local one; one left out is skipped. Without `apply` the answer is a preview and nothing is " +
          "written. With `apply: true` the file wins for what it holds, nothing absent from it is deleted, and a key the live structure " +
          "no longer has is written and reported as orphaned; all writes are one transaction. An unknown format or a newer version is " +
          "refused (400). The preview lists what it left out in `skipped`, and each item carries a stable `id`. Names are limited to 200 characters and descriptions to 2,000.",
        requestBody: jsonBody("#/components/schemas/OntologyImportRequest"),
        responses: {
          200: jsonResponse(
            "The preview",
            "#/components/schemas/OntologyImportResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
    },
    "/api/ontology/concepts": {
      get: {
        tags: ["Connections"],
        summary: "List concepts",
        description:
          "The concepts of the caller's tenant: one thing (Customer) linked across connections by a key. Each carries only its " +
          "sides on connections the caller can use; a concept with no such side is left out, except for an admin, who sees all. " +
          "A side whose entity or key property its connection no longer reports has `missing` set to `entity` or `keyProperty`; " +
          "nothing is written by a read, and a connection that describes no structure flags nothing. `live=0` skips reading " +
          "each mapped connection's schema and flags nothing (the query editor, which only needs the sides).",
        parameters: [
          {
            name: "live",
            in: "query",
            required: false,
            description:
              "`0` skips the live schema read and the `missing` flag.",
            schema: { type: "string", enum: ["0", "1"] },
          },
        ],
        responses: {
          200: jsonResponse("The concepts", "#/components/schemas/Concepts"),
          401: R.unauthorized,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Connections"],
        summary: "Create a concept",
        description:
          "Creators and admins who can use every side's connection (403 otherwise; readers too). A side names an entity and a key " +
          "property by the term keys the connection reports now (400 when it does not). A concept may have several sides on one " +
          "connection; a side is unique by connection, entity and key property. `name` and `parameter` are each unique in the " +
          "tenant (409). `parameter` holds letters, digits and underscores, with a leading `param_` stripped as every dashboard " +
          "parameter is. Names are limited to 200 characters and descriptions to 2,000, and are shown as text.",
        requestBody: jsonBody("#/components/schemas/ConceptRequest"),
        responses: {
          201: jsonResponse("The concept", "#/components/schemas/Concept"),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          409: bodyResponse("A concept of this name or parameter exists.", {
            $ref: "#/components/schemas/ErrorResponse",
          }),
          500: R.serverError,
        },
      },
    },
    "/api/ontology/concepts/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      patch: {
        tags: ["Connections"],
        summary: "Replace a concept",
        description:
          "Replaces the name, parameter, description and the sides on connections the caller can use, under the rules of creating " +
          "one; sides on other connections stay as they are (a side in the body on one the caller cannot use is refused, 403). " +
          "An admin changes every side. A concept with no side the caller can use answers 404, as a missing one does. " +
          "A creator changing the parameter of a concept that has a side on a connection they cannot use is refused, 403. " +
          "Two identical sides answer 400.",
        requestBody: jsonBody("#/components/schemas/ConceptRequest"),
        responses: {
          200: jsonResponse("The concept", "#/components/schemas/Concept"),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          409: bodyResponse("A concept of this name or parameter exists.", {
            $ref: "#/components/schemas/ErrorResponse",
          }),
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Connections"],
        summary: "Delete a concept",
        description:
          "An admin deletes the concept and its sides. A creator removes only their sides, those on connections they can use; the " +
          "concept goes when none remain and stays for others otherwise. 404 when the caller can use none of its sides. " +
          "Deleting a connection removes its sides.",
        responses: {
          200: R.deleteSuccess,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },
    "/api/connectors": {
      get: {
        tags: ["Connections"],
        summary: "List installed connectors",
        description:
          "Every connector this server can connect with, as plain data: label, category, icon, query language and the fields its connection form needs. Reads no database and is the same for every tenant.",
        responses: {
          200: {
            description: "Connector descriptors",
            content: {
              "application/json": {
                schema: envelope({
                  type: "array",
                  items: { $ref: "#/components/schemas/ConnectorDescriptor" },
                }),
              },
            },
          },
          401: R.unauthorized,
        },
      },
    },

    // ── Dashboards ────────────────────────────────────────────────────
    "/api/dashboards": {
      get: {
        tags: ["Dashboards"],
        summary: "List dashboards",
        description:
          "Admins see every dashboard in the tenant; creators see the ones they own, are shared on, or that are public; " +
          "readers see the ones shared with them or public; their own only when it is public. Most recently updated first.",
        parameters: [...PAGINATION_PARAMS],
        responses: {
          200: paginatedResponse(
            "Paginated list of dashboard summaries",
            "#/components/schemas/DashboardSummary",
          ),
          401: R.unauthorized,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Dashboards"],
        summary: "Create dashboard",
        requestBody: jsonBody("#/components/schemas/CreateDashboardRequest"),
        responses: {
          201: jsonResponse(
            "Dashboard created",
            "#/components/schemas/Dashboard",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/dashboards/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Dashboards"],
        summary: "Get dashboard",
        description:
          "Returns the stored dashboard, layout included, with the caller's role. " +
          "A dashboard the caller cannot open answers 404.",
        responses: {
          200: jsonResponse(
            "Dashboard detail",
            "#/components/schemas/DashboardDetail",
          ),
          401: R.unauthorized,
          404: R.notFound,
          500: R.serverError,
        },
      },
      put: {
        tags: ["Dashboards"],
        summary: "Update dashboard",
        description:
          "The owner, an editor or an admin may save. Readers and users without write permission get 403, so does a " +
          "caller with only a viewer share; a caller with no share (a merely public dashboard included) gets 404. " +
          "Only the owner or an admin may change `isPublic` (403); anyone else may re-send the stored value, which is " +
          "not written: when no other field (name, description, tags, layoutJson) is sent the stored dashboard is answered as it is and `version` is not bumped. " +
          "An accepted save that sends one of those fields adds one to `version`, even one that changes no value. " +
          "A save answers 403 when its layout adds a connection the caller cannot use, or adds or changes a query while the dashboard names a connection neither the caller nor its owner can use. " +
          "Adding a form, or changing a form's query, connection or database, needs the caller's own access to that connection even when the dashboard already uses it: " +
          "the connection's owner, anyone in the tenant once it is shared, or an admin. A form left as saved stays.",
        requestBody: jsonBody("#/components/schemas/UpdateDashboardRequest"),
        responses: {
          200: jsonResponse(
            "Updated dashboard",
            "#/components/schemas/Dashboard",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          409: bodyResponse(
            "Saved from a stale copy: `expectedVersion` is not the current version, or another save (or connection re-assignment) landed first; a dashboard deleted mid-save also answers 409",
            { $ref: "#/components/schemas/ErrorResponse" },
          ),
          413: R.tooLarge,
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Dashboards"],
        summary: "Delete dashboard",
        description:
          "Only the owner or an admin can delete. Readers and users without write permission get 403; anyone else, " +
          "a shared editor included, gets 404.",
        responses: {
          200: jsonResponse(
            "Dashboard deleted",
            "#/components/schemas/DeletedResult",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },
    "/api/dashboards/{id}/duplicate": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      post: {
        tags: ["Dashboards"],
        summary: "Duplicate dashboard",
        description:
          "Creates a private copy owned by the caller, named '<name> (copy)'. Readers and users without write permission " +
          "get 403. A non-admin can copy only a dashboard they own or are shared on (a merely public one answers 404), " +
          "and every connection it names must be one they can use (403). Admins can copy any dashboard in the tenant.",
        responses: {
          201: jsonResponse(
            "Duplicate created",
            "#/components/schemas/Dashboard",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },
    "/api/dashboards/{id}/reassign-connection": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      post: {
        tags: ["Dashboards"],
        summary: "Re-assign this dashboard's widgets to another connection",
        description:
          "Re-points widgets on THIS dashboard from one connection to another, " +
          "leaving other dashboards using the same source untouched. Omit " +
          "fromConnectionId (or pass an empty string) to fill in widgets that " +
          "have no connection — e.g. after an import that skipped one. " +
          "Content-only widgets (markdown, iframe) are never re-assigned. " +
          "Requires editor access to the dashboard; the target connection must " +
          "be one the caller can query, and must share the source's connector " +
          "type when a real source is given. Widget queries are NOT validated " +
          "against the target schema — incompatible queries fail at render time.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["targetConnectionId"],
                properties: {
                  fromConnectionId: {
                    type: "string",
                    description:
                      "Source connection id. Empty or omitted targets widgets with no connection.",
                  },
                  targetConnectionId: {
                    type: "string",
                    minLength: 1,
                    description: "Connection to re-point the widgets to.",
                  },
                },
              },
            },
          },
        },
        responses: {
          200: jsonResponse("Widgets re-assigned", {
            type: "object",
            properties: {
              dashboardsUpdated: { type: "integer" },
              widgetsReassigned: { type: "integer" },
            },
          }),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
        },
      },
    },
    "/api/dashboards/{id}/export": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Dashboards"],
        summary: "Export dashboard",
        description:
          "Exports the dashboard as a NeoBoard export file (formatVersion 1), the file POST /api/dashboards/import reads. " +
          "Anyone who can view the dashboard can export it: its owner, anyone it is shared with, any tenant user when it is " +
          "public, and admins; anyone else gets 404, never 403. Each connection a widget uses becomes a key (`conn_0`, `conn_1`, …) " +
          "naming only its connector type and name; no connection id, config or credential is in the file. " +
          "A widget's connection is exported by name and type whether it is the caller's own or one shared in the tenant (#2000). " +
          "The export answers 500 when a widget names a connection that no longer exists, or when the stored layout is null or has no pages.",
        responses: {
          200: {
            description:
              "The export file itself, sent as a download (`Content-Disposition: attachment`): the one response not wrapped in the `{ data, error, meta }` envelope.",
            headers: {
              "Content-Disposition": {
                schema: { type: "string" },
                description:
                  'attachment; filename="dashboard-<slugified name>.json"',
              },
            },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/DashboardExport" },
              },
            },
          },
          401: R.unauthorized,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },
    "/api/dashboards/import": {
      post: {
        tags: ["Dashboards"],
        summary: "Import dashboard",
        description:
          "Creates a dashboard, owned by the caller and private, from a NeoBoard export (GET /api/dashboards/{id}/export) " +
          "or a NeoDash dashboard file, which is converted. Needs write permission (403). Map each export connection key to a " +
          "connection the caller can use (their own, any shared in the tenant, or, for an admin, any in the tenant), or skip it; a skipped key's widgets arrive with no connection. In a NeoBoard file a key " +
          "left neither mapped nor skipped stays as its widgets' `connectionId` (e.g. `conn_0`), which names no connection " +
          "and is not counted as unassigned; a NeoDash file's widgets then arrive with no connection. In a NeoBoard file " +
          "`connections` is the index of keys: a widget `connectionId` that is not one of its keys answers 400 naming the " +
          "widget's path, a mapped or skipped key that is not one answers 400 naming the key, and a mapping target of " +
          "another connector type than its key's `type` answers 400. Any other mapping target, " +
          "including one in another tenant, answers 400 `Invalid connection mapping`; a finished layout naming a connection the caller cannot use answers 403. The name is the file's " +
          "(`Imported Dashboard` for a NeoDash file whose title is missing or blank), with ' (imported)' appended when the tenant already has " +
          "a dashboard of that name. A body that is not JSON answers 400 `VALIDATION_ERROR`; an invalid NeoBoard file answers " +
          "400 naming the offending field; a malformed NeoDash report can answer 500.",
        requestBody: jsonBody("#/components/schemas/ImportDashboardRequest"),
        responses: {
          201: jsonResponse(
            "Dashboard imported",
            "#/components/schemas/ImportedDashboard",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/dashboards/{id}/share": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Dashboards"],
        summary: "List dashboard shares",
        description:
          "The dashboard's owner or an admin only. Anyone else, a sharee (editor included) or a viewer of a public " +
          "dashboard, gets 404, as does a dashboard outside the tenant. Not paginated, in no particular order; " +
          "an empty array when nobody has a share.",
        responses: {
          200: jsonResponse("Share assignments", {
            type: "array",
            items: { $ref: "#/components/schemas/DashboardShare" },
          }),
          401: R.unauthorized,
          404: R.notFound,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Dashboards"],
        summary: "Share dashboard with user",
        description:
          "Creates the share, or changes the role of the user's existing share; both answer 201. " +
          "The dashboard's owner or an admin only; anyone else gets 404, before the body is read. " +
          "Readers and users without write permission get 403, before anything is read. " +
          "An email that matches no user in the tenant answers 404 `User not found` (emails are matched ignoring case and surrounding spaces, #2001); " +
          "the caller's own email answers 400 `Cannot share with yourself`, and the dashboard owner's email " +
          "(an admin managing someone else's dashboard) answers 400 `User already owns this dashboard`; neither writes a share. " +
          "A disabled user still matches and is shared with.",
        requestBody: jsonBody("#/components/schemas/ShareDashboardRequest"),
        responses: {
          201: jsonResponse(
            "Share created or updated",
            "#/components/schemas/SuccessResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: bodyResponse(
            "A session that must change its password first, or a caller without write permission.",
            {
              $ref: "#/components/schemas/ErrorResponse",
            },
          ),
          404: R.notFound,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Dashboards"],
        summary: "Remove dashboard share",
        description:
          "The dashboard's owner or an admin only; anyone else gets 404. " +
          "Readers and users without write permission get 403, before anything is read. " +
          "A `shareId` that matches no share of this dashboard still answers 200.",
        parameters: [
          {
            name: "shareId",
            in: "query",
            required: true,
            schema: { type: "string" },
            description:
              "The share's `id`, from GET /api/dashboards/{id}/share.",
          },
        ],
        responses: {
          200: jsonResponse(
            "Share removed",
            "#/components/schemas/SuccessResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: bodyResponse(
            "A session that must change its password first, or a caller without write permission.",
            {
              $ref: "#/components/schemas/ErrorResponse",
            },
          ),
          404: R.notFound,
          500: R.serverError,
        },
      },
    },

    // ── Query ─────────────────────────────────────────────────────────
    "/api/query": {
      post: {
        tags: ["Query"],
        summary: "Execute read query",
        description:
          "Executes a read-only query against a connected database. Results are capped at the connection's `maxRows`, " +
          `else ${DEFAULT_MAX_ROWS} rows; a request's \`rowLimit\` can only lower that. \`meta.rowLimit\` is the cap applied. ` +
          "A query the connector judges at fault, such as a syntax error or a missing column, answers 422 `QUERY_ERROR` with the driver's message. " +
          "A write that read-only execution stopped carries `error.details.blockedWrite: true` on that 422, whatever the connector.\n\n" +
          "**Readers send `ref` only.** A reader, by session or API key, who sends `query` answers 403, even text a dashboard saves: " +
          '"Readers can only run the queries saved on dashboards they can open."\n\n' +
          "**Who may run what.** For creators and admins: an admin, the connection's owner, or anyone in the tenant when the connection is shared, runs any query on it. " +
          "Anyone else needs a dashboard that uses the connection. Edit access (the dashboard's owner or an editor share) runs any query, " +
          "while the caller may write and the dashboard's owner can use the connection. View access (a viewer share, a public dashboard, " +
          "or an owner or editor share without edit access) runs only a query one of those dashboards saves (a widget's query, or a " +
          "parameter selector's or form field's seed query), on that widget's connection and saved database; anything else answers 403. " +
          "Without either, the answer is 404, the same as for a connection that does not exist.\n\n" +
          "**A saved widget's query, by reference.** Send `ref` instead of `query` to run a query a dashboard saves, so the body stays small behind a proxy that caps request bodies at a few KB. " +
          "The caller needs only view access to the dashboard, as for a saved query above; the server runs the saved text, read-only, on the widget's saved connection and database, and `database` is ignored. " +
          'A dashboard the caller cannot open, an unknown widget, a widget saved on another connection than `connectionId`, a form\'s own (write) query and a widget with no such query all answer one 404, "Widget not found". ' +
          "`query` and `ref` together, or neither, answer 400.\n\n" +
          "**A long draft query.** The editor sends a body over 2 KB with `Content-Encoding: gzip`, so a draft of about 30 KB passes a proxy that caps bodies at 8 KB. " +
          "Only gzip is decoded here (another encoding answers 400); a body that inflates past 1 MiB answers 413.\n\n" +
          "A non-empty `tenantId` in the body must equal the session's, or the answer is 403. Unknown body keys are stripped, not rejected.",
        parameters: [
          { $ref: "#/components/parameters/QueryPriorityHeader" },
          REQUEST_ID_HEADER,
        ],
        requestBody: jsonBody("#/components/schemas/QueryRequest"),
        responses: {
          200: bodyResponse("Query results", {
            $ref: "#/components/schemas/QueryResponse",
          }),
          400: R.badRequest,
          401: R.unauthorized,
          403: {
            ...R.forbidden,
            description:
              "A reader sent `query` instead of `ref`; a view-level caller sent a query or database no dashboard saves; or `tenantId` is not the session's",
          },
          404: R.notFound,
          413: R.tooLarge,
          422: R.queryError,
          500: R.serverError,
          502: R.connectorDown,
          504: R.queryTimeout,
          503: R.busy,
        },
      },
    },
    "/api/query/write": {
      post: {
        tags: ["Query"],
        summary: "Execute write query",
        description:
          "Executes a write query against a connected database. " +
          "A form submit sends `widgetId` and `dashboardId`: anyone who can open that dashboard may submit a form it saves, whatever their `canWrite` and whoever owns the connection. " +
          "The server runs the form's saved query on the form's saved connection and database, and binds only the parameters of the form's own fields, ignoring any other. " +
          "The submit names the query text the page shows, either as `query` (which must equal the saved text exactly) or as `queryHash`, the SHA-256 hex of that text, which keeps a long query under a proxy's body cap; it sends one of the two. " +
          "A dashboard the caller cannot open, a widget it does not hold or holds on another connection, a form saved with an empty query or with other query text than the one named, and a form submit that names none answer 404, the same as a dashboard that does not exist. " +
          "Any other write requires `canWrite` and a connection the caller owns; a stored widget that is not a form also needs write mode on, and runs on its saved database when its connection allows a per-card database. " +
          "A database constraint the submitted values violate is the caller's error, not the server's: a NOT NULL, " +
          "foreign-key, check, exclusion, length, format or date/time violation, or a graph constraint violation, answers 400 (a NOT NULL violation names its column in " +
          "`error.details.column`), a unique violation 409, and a read-only connection 403. " +
          "A statement the connector judges at fault answers 422 `QUERY_ERROR` with only the fallback message, since the driver's would echo the submitted values. " +
          `The rows a write returns are capped like a read's, at the connection's \`maxRows\` or ${DEFAULT_MAX_ROWS}, and \`meta.truncated\` is present, and true, when there were more; the write itself is never cut short.\n\n` +
          "A write always runs at scheduler priority 1; `x-query-priority` is not read. " +
          "A 503 with `queue_timeout` (`Retry-After: 5`) or `queue_full` means the write never started. " +
          "A 503 with `transient` (`Retry-After: 3`), a 502, a 504 or a 500 can arrive after the database applied the write, so retrying it may run the write twice; the error message then says that it may or may not have been saved. " +
          "One such 500 is the server's own deadline, which fails a write the connector has not answered within its longest configured timeout (at least 30 seconds) plus 10 seconds while the connector may still commit it: retrying it may run the write twice. " +
          "A write is never shed. " +
          "Unknown body keys are stripped, not rejected: a `rowLimit` or `database` sent here is ignored.",
        parameters: [REQUEST_ID_HEADER],
        requestBody: jsonBody("#/components/schemas/WriteQueryRequest"),
        responses: {
          200: bodyResponse("Query results", {
            $ref: "#/components/schemas/WriteQueryResponse",
          }),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          409: bodyResponse("A record with these values already exists", {
            $ref: "#/components/schemas/ErrorResponse",
          }),
          413: R.tooLarge,
          422: R.queryError,
          500: R.serverError,
          502: R.connectorDown,
          504: R.queryTimeout,
          503: R.busy,
        },
      },
    },

    // ── Users ─────────────────────────────────────────────────────────
    "/api/users": {
      get: {
        tags: ["Users"],
        summary: "List users",
        description:
          "Returns the users in the caller's tenant, newest first (`createdAt` descending, then `id`). **Admin only.**",
        parameters: [...PAGINATION_PARAMS],
        responses: {
          200: paginatedResponse(
            "Paginated list of users",
            "#/components/schemas/User",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Users"],
        summary: "Create user",
        description:
          "Creates a user in the caller's tenant. **Admin only.** Two concurrent creates with the same email can " +
          "answer 500 rather than 409.",
        requestBody: jsonBody("#/components/schemas/CreateUserRequest"),
        responses: {
          201: jsonResponse("User created", "#/components/schemas/CreatedUser"),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          409: bodyResponse(
            "A user with this email already exists in the tenant (emails are matched ignoring case and surrounding spaces, #2001)",
            { $ref: "#/components/schemas/ErrorResponse" },
          ),
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/users/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Users"],
        summary: "Get user",
        description: "Returns a single tenant-scoped user. **Admin only.**",
        responses: {
          200: jsonResponse("User detail", "#/components/schemas/User"),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
      patch: {
        tags: ["Users"],
        summary: "Update user",
        description:
          "Changes a user's role, write permission or disabled state. **Admin only.** An admin cannot PATCH their own " +
          "user, whatever the body: that answers 400 `You cannot change your own role`. Role and write changes apply " +
          "from the user's next request, for sessions and API keys alike. A lower role also ends the user's sessions, " +
          "except one refreshed in the 30 seconds before the change.",
        requestBody: jsonBody("#/components/schemas/UpdateUserRequest"),
        responses: {
          200: jsonResponse("Updated user", "#/components/schemas/User"),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Users"],
        summary: "Delete user",
        description:
          "Deletes a user in the caller's tenant for good, with their connections, dashboards, shares, widget templates " +
          "and API keys. **Admin only.** Their shared connections go too, with no in-use check, so other users' widgets " +
          "on them stop working. Only the caller's own account is protected (400); any other admin can be deleted.",
        responses: {
          200: R.deleteSuccess,
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },

    "/api/users/{id}/reset-password": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      post: {
        tags: ["Users"],
        summary: "Reset a user's password",
        description:
          "Sets the password of another user in the caller's tenant. **Admin only.** Send `newPassword`, or " +
          "`generatePassword: true` for a random 16-character one, answered once as `generatedPassword`; sending " +
          "both, or neither, answers 400 `BAD_REQUEST`. The caller's own id answers 400: use " +
          "PUT /api/users/me/password. A user outside the tenant answers 404. " +
          ENDS_SESSIONS,
        requestBody: jsonBody("#/components/schemas/ResetPasswordRequest"),
        responses: {
          200: jsonResponse(
            "Password reset",
            "#/components/schemas/ResetPasswordResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/model-provider": {
      get: {
        tags: ["Settings"],
        summary: "Get the workspace's AI provider",
        description:
          "Admin only (#2417). `configured: false` when none is saved. The key is write-only: the response says `hasKey` " +
          "and whether it can still be decrypted (`keyReadable`), never the key or its ciphertext. `allowSummaries` is the switch of `/api/ai/summary`.",
        responses: {
          200: jsonResponse(
            "The provider, or `{ configured: false }`",
            "#/components/schemas/ModelProvider",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
      put: {
        tags: ["Settings"],
        summary: "Save the workspace's AI provider",
        description:
          "Admin only. One provider per workspace; this replaces it. A blank `apiKey` keeps the stored key, but only when " +
          "`kind` and the `baseUrl` origin are both unchanged. The ticked `models` are cleared when `kind` or any part of `baseUrl` changes, sent or not. Anthropic needs a key; OpenAI-compatible needs `baseUrl` and may have none. Writes one " +
          "`model_provider.update` audit entry saying that the key changed, never the key.",
        requestBody: jsonBody("#/components/schemas/ModelProviderRequest"),
        responses: {
          200: jsonResponse("Saved", "#/components/schemas/SuccessResult"),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Settings"],
        summary: "Remove the workspace's AI provider",
        description:
          "Admin only. Deletes the provider and its saved key; AI features turn off for everyone. Writes one " +
          "`model_provider.delete` audit entry.",
        responses: {
          200: jsonResponse("Removed", "#/components/schemas/DeletedResult"),
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
    },
    "/api/model-provider/test": {
      post: {
        tags: ["Settings"],
        summary: "Test an AI provider with the form's values",
        description:
          "Admin only. Sends one tiny completion with the body's values, saved or not, and answers inside 15 seconds. " +
          "Answers 200 once the body is valid: `success` and a `code` (`ok`, `auth`, `model`, `unreachable`, `timeout`, " +
          "`key_unreadable`, `other`) with a message in words. A blank `apiKey` uses the stored key only for the same `kind` and `baseUrl` origin; " +
          "with no key to use, Anthropic answers 400 `VALIDATION_ERROR`.",
        requestBody: jsonBody("#/components/schemas/ModelProviderRequest"),
        responses: {
          200: jsonResponse(
            "The outcome",
            "#/components/schemas/ModelProviderTestResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/model-provider/models": {
      get: {
        tags: ["Settings"],
        summary: "List the models the saved AI provider has",
        description:
          "Admin only (#2854). Asks the saved provider's endpoint, with the saved key, for its models, inside 15 seconds. " +
          "An endpoint that cannot list (no `/models`, an error, no answer) answers an empty list. An entry whose id is blank, over 200 characters or " +
          "carries the key is left out, ids are listed once, and past 1,000 the list is cut (`cut`). Nothing of the key is returned.",
        responses: {
          200: jsonResponse(
            "`{ models, cut }`",
            "#/components/schemas/ModelProviderModels",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
    },
    "/api/ai/generate-query": {
      get: {
        tags: ["Settings"],
        summary: "Whether the workspace has an AI provider saved",
        description:
          "Any signed-in user (#2418). Whether one is saved, the models an admin ticked for the chat (#2854) and whether " +
          "summaries of results are allowed (#2852); nothing else of the provider. The widget editor shows its chat only when `available` is true (#2845).",
        responses: {
          200: jsonResponse(
            "`{ available, models, summaries }`",
            "#/components/schemas/GenerateQueryAvailable",
          ),
          401: R.unauthorized,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Query"],
        summary: "Write one read query from one sentence",
        description:
          "Not for a reader, and not for a form widget (#2418). Sends the sentence and the connection's model (names, types, " +
          "descriptions and joins; never rows, credentials or hidden terms) to the workspace's AI provider in one completion, " +
          "and answers the one query in its reply, with the model's names found in it. Runs no user query and reads no rows. At most 10 " +
          "per user per minute (503 `rate_limited`), a sentence of at most 500 characters, 60 seconds for the provider. A refusal " +
          "carries `error.details.reason`: `not_configured`, `not_a_query` (422), `model_too_large` (413, with `terms`), " +
          "`rate_limited`, `structure`, `timeout` (504) or `provider`. The provider's own text is never returned. Writes one " +
          "`query.generate` audit entry with the connection and chart type, never the sentence or the query.",
        requestBody: jsonBody("#/components/schemas/GenerateQueryRequest"),
        responses: {
          200: jsonResponse(
            "The query and the terms found",
            "#/components/schemas/GeneratedQuery",
          ),
          400: describeRefusal(
            "Not a valid request (the form chart type, an empty or over-long sentence), `error.details.reason` is `not_configured` (the workspace has no AI provider saved), or `database_override`: the body names a `database`, and the model is the connection's default database's.",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: describeRefusal(
            "`error.details.reason` is `model_too_large`: the connection's model has too many terms (`error.details.terms`) to send in one request. Nothing was sent.",
          ),
          422: describeRefusal(
            "`error.details.reason` is `not_a_query`: the provider's answer was not exactly one fenced query. Its text is not returned.",
          ),
          502: describeRefusal(
            "`error.details.reason` is `structure` (the connection's structure cannot be read) or `provider` (the provider failed; `error.details.code` is its error code, never its text).",
          ),
          503: describeRefusal(
            "`error.details.reason` is `rate_limited`: more than 10 descriptions by this user in a minute. `Retry-After` says how long to wait.",
          ),
          504: describeRefusal(
            "`error.details.reason` is `timeout`: the AI provider did not answer within 60 seconds.",
          ),
          500: R.serverError,
        },
      },
    },
    "/api/ai/chat": {
      post: {
        tags: ["Query"],
        summary: "Ask for a chart, or for a change to one",
        description:
          "The widget editor's chat (#2845). Not for a reader. One request per question, with no earlier messages: the words, the " +
          "query in the editor, the names of the dashboard's filters and of the parameters its click actions and that query use (never their values) and the connection's model (never rows, " +
          "credentials or hidden terms) go to the workspace's AI provider. `model` picks one of the ticked models; with none " +
          "sent the first ticked answers, or the typed one when none is ticked. Answers a chart type, one query and one line about " +
          "it, or why it cannot. An answer that is not exactly that, names a chart the connection cannot draw or holds a " +
          "`$` parameter that is not one of the sent names is thrown away. Runs no user query and reads no rows. Shares the limit of 10 per user " +
          "per minute with the other AI routes. Writes one `query.generate` audit entry with the connection and chart type, " +
          "never the words or the query.",
        requestBody: jsonBody("#/components/schemas/ChatRequest"),
        responses: {
          200: jsonResponse(
            "The chart, or why not",
            "#/components/schemas/ChatAnswer",
          ),
          400: describeRefusal(
            "Not a valid request (an empty or over-long sentence, a query over 8,000 characters, more than 100 filter names), or `error.details.reason` is `not_configured` (no AI provider saved), `database_override` (the body names a `database`), `chart_not_written` (the chat does not write this chart type) or `model_not_offered` (`model` is not one of the ticked models).",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: describeRefusal(
            "`error.details.reason` is `model_too_large`: the connection's model has too many terms (`error.details.terms`) to send. Nothing was sent.",
          ),
          422: describeRefusal(
            "`error.details.reason` is `unusable`: the provider's answer could not be used. Its text is not returned.",
          ),
          502: describeRefusal(
            "`error.details.reason` is `structure` (the connection's structure cannot be read) or `provider` (the provider failed; `error.details.code` is its error code, never its text).",
          ),
          503: describeRefusal(
            "`error.details.reason` is `rate_limited`: more than 10 questions by this user in a minute. `Retry-After` says how long to wait.",
          ),
          504: describeRefusal(
            "`error.details.reason` is `timeout`: the AI provider did not answer within 60 seconds.",
          ),
          500: R.serverError,
        },
      },
    },
    "/api/ai/summary": {
      post: {
        tags: ["Query"],
        summary: "Say what a query's rows show",
        description:
          "The editor chat's Summarise button (#2852), the one AI route that sends rows. Not for a reader, and only while an " +
          "admin has set `allowSummaries` on the provider. The server runs `query` itself, read-only, on a connection the " +
          "caller can use, and sends the question, the column names and at most the first 200 rows, each value cut at 200 " +
          "characters, and at most 100,000 characters of columns and rows in all. It takes no rows from the request. Shares the limit of 10 per user per minute with the other AI " +
          "routes, and gives the provider 60 seconds. Writes one `query.generate` audit entry (`as: summary`) before the " +
          "rows are sent, with the connection and chart type, never rows, words or the query.",
        requestBody: jsonBody("#/components/schemas/SummaryRequest"),
        responses: {
          200: jsonResponse(
            "The summary, and what was sent",
            "#/components/schemas/SummaryAnswer",
          ),
          400: describeRefusal(
            "Not a valid request (an empty or over-long sentence or query), or `error.details.reason` is `not_configured`, `database_override` or `model_not_offered`.",
          ),
          401: R.unauthorized,
          403: describeRefusal(
            "A reader, or `error.details.reason` is `summaries_off`: no admin has allowed summaries.",
          ),
          404: R.notFound,
          413: R.tooLarge,
          422: describeRefusal(
            "`error.details.reason` is `query_failed`, `no_rows` or `too_wide` (nothing was sent), or `no_summary` (the provider answered nothing).",
          ),
          502: describeRefusal(
            "`error.details.reason` is `provider`: the provider failed; `error.details.code` is its error code, never its text.",
          ),
          503: describeRefusal(
            "`error.details.reason` is `rate_limited`: more than 10 AI requests by this user in a minute. `Retry-After` says how long to wait.",
          ),
          504: describeRefusal(
            "`error.details.reason` is `timeout`: the AI provider did not answer within 60 seconds.",
          ),
          500: R.serverError,
        },
      },
    },
    "/api/ai/fill-picks": {
      post: {
        tags: ["Query"],
        summary: "Fill the query builder's picks from one sentence",
        description:
          "Not for a reader, and not for a form widget (#2663). Sends what `/api/ai/generate-query` sends (the sentence and the " +
          "connection's model: names, types, descriptions and joins; never rows, credentials or hidden terms) to the workspace's " +
          "AI provider, and believes of the answer only picks that name visible terms and that the connector's builder takes. " +
          "Answers `{ picks, unsaidRows }` (`unsaidRows`: the sentence named no number, so `picks.rows` is 1000), or " +
          "`{ misfit: { part, reason } }` when the picks cannot say the whole sentence; both are 200. Writes no query and reads no " +
          "rows. The limit of 10 per user per minute is shared with `/api/ai/generate-query`. Writes one `query.generate` audit " +
          "entry with the connection, chart type and `as: picks`, never the sentence, the answer or the picks.",
        requestBody: jsonBody("#/components/schemas/GenerateQueryRequest"),
        responses: {
          200: jsonResponse(
            "The picks, or the part that does not fit",
            "#/components/schemas/FilledPicks",
          ),
          400: describeRefusal(
            "Not a valid request (the form chart type, an empty or over-long sentence), or `error.details.reason` is `not_configured` (no AI provider saved), `database_override` (the body names a `database`) or `cannot_draw` (Build writes nothing for this chart on this connection; no model is called and the limit is not used).",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: describeRefusal(
            "`error.details.reason` is `model_too_large`: the connection's model has too many terms (`error.details.terms`) to send in one request. Nothing was sent.",
          ),
          422: describeRefusal(
            "`error.details.reason` is `not_picks`: the provider's answer did not pass the checks. Its text is not returned.",
          ),
          502: describeRefusal(
            "`error.details.reason` is `structure` (the connection's structure cannot be read) or `provider` (the provider failed; `error.details.code` is its error code, never its text).",
          ),
          503: describeRefusal(
            "`error.details.reason` is `rate_limited`: more than 10 sentences by this user in a minute, across this route and Describe. `Retry-After` says how long to wait.",
          ),
          504: describeRefusal(
            "`error.details.reason` is `timeout`: the AI provider did not answer within 60 seconds.",
          ),
          500: R.serverError,
        },
      },
    },
    "/api/query-builder": {
      post: {
        tags: ["Query"],
        summary:
          "What can be picked for a path, or the query text for a set of picks",
        description:
          "Not for a reader (#1696). `action: options` answers what the connection's connector can build (`steps`), the visible entities to " +
          "start from, what can be followed from the end of `path` and the fields each step of it offers; `action: build` answers the query " +
          "text for `picks`. Every picked name must be in the caller's visible Model for this connection; the steps and fields must be " +
          "what the connector declares. A filter holds exactly one of `parameter` (a dashboard parameter's name, `[A-Za-z0-9_]+`) or " +
          "`value` (text, at most 500 characters: a number with a point for decimals, a text without NUL or `$param_`, a day `YYYY-MM-DD`, " +
          "`true` or `false`, as the field's `valueType` says). A value is refused (400) unless `steps.typedValues` is true; the connector " +
          "checks it again and quotes it into the text. A date compares by whole day. Names " +
          "holding `$param_` are not offered and are refused. A connection whose connector has no query builder is refused (400). " +
          "Reads no rows: it reads the connection's structure through the same five-minute schema cache as the Model pane (a miss contacts the database once), writes no audit entry and has no rate limit; it never logs the picks or the text.",
        requestBody: jsonBody("#/components/schemas/QueryBuilderRequest"),
        responses: {
          200: jsonResponse(
            "The options for the path, or `{ query }`",
            "#/components/schemas/QueryBuilderAnswer",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          502: describeRefusal(
            "`error.details.reason` is `structure`: the connection's structure cannot be read.",
          ),
          500: R.serverError,
        },
      },
    },
    "/api/settings": {
      get: {
        tags: ["Settings"],
        summary: "Get the runtime settings",
        description:
          "Admin only. Every setting an admin can change live (#2416) with the value in force and where it comes from: " +
          "`locked` (pinned by `SETTINGS_LOCKED`), `database` (set in Settings -> System), `env` or `default`. `base` is " +
          "what a reset returns to. The session length is read-only.",
        responses: {
          200: jsonResponse(
            "The settings",
            "#/components/schemas/SystemSettings",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
      put: {
        tags: ["Settings"],
        summary: "Change runtime settings",
        description:
          "Admin only. `changes` maps a setting key to its new value, or to `null` to return it to the env value or the " +
          "default. Unknown keys, locked keys and values out of range answer 400 and nothing is written. Each changed " +
          "key writes one `settings.update` audit entry. The server that handles the call applies it at once; other " +
          "replicas follow within 30 seconds.",
        requestBody: jsonBody("#/components/schemas/UpdateSettingsRequest"),
        responses: {
          200: jsonResponse(
            "The settings after the change",
            "#/components/schemas/SystemSettings",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/users/me": {
      get: {
        tags: ["Users"],
        summary: "Get your profile",
        description:
          "Returns the caller's own user, for a session or an API key. 404 when that user no longer exists.",
        responses: {
          200: jsonResponse(
            "The caller's profile",
            "#/components/schemas/UserProfile",
          ),
          401: R.unauthorized,
          404: R.notFound,
          500: R.serverError,
        },
      },
      put: {
        tags: ["Users"],
        summary: "Change your display name",
        description:
          "Changes the caller's own name; other keys are ignored. Needs no write permission, so a reader can rename " +
          "themselves. A session that must change its password first answers 403.",
        requestBody: jsonBody("#/components/schemas/UpdateProfileRequest"),
        responses: {
          200: jsonResponse(
            "Name changed",
            "#/components/schemas/SuccessResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/users/me/password": {
      put: {
        tags: ["Users"],
        summary: "Change your password",
        description:
          "Changes the caller's own password once `currentPassword` matches (403 `Current password is incorrect` " +
          "otherwise) and 400 when `newPassword` equals the current one. 404 for a user with no password, such as one provisioned through single sign-on. Clears " +
          "`forcePasswordChange`: this is the one changing call a session that must change its password can make. " +
          ENDS_SESSIONS +
          " The response re-issues the caller's session cookie, best effort.",
        requestBody: jsonBody("#/components/schemas/ChangePasswordRequest"),
        responses: {
          200: jsonResponse(
            "Password changed",
            "#/components/schemas/SuccessResult",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },

    // ── Widget Templates ──────────────────────────────────────────────
    "/api/widget-templates": {
      get: {
        tags: ["Widget Templates"],
        summary: "List widget templates",
        description:
          "Every template in the caller's tenant, not only the caller's own, oldest first (`createdAt`, then `id`).",
        parameters: [
          ...PAGINATION_PARAMS,
          {
            name: "chartType",
            in: "query",
            schema: { type: "string" },
            description: "Only templates of this chart type (exact match).",
          },
          {
            name: "connectorType",
            in: "query",
            schema: {
              type: "string",
              description:
                "A connector type; GET /api/connectors lists the installed ones. Not validated: a type that is not installed answers 200 with the templates stored under that exact type (normally none) plus those that need no connection. An empty value applies no filter.",
            },
            description:
              "Templates for this connector type, plus every template that needs no connection (`connectorType` null).",
          },
        ],
        responses: {
          200: paginatedResponse(
            "Paginated list of widget templates",
            "#/components/schemas/WidgetTemplate",
          ),
          401: R.unauthorized,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Widget Templates"],
        summary: "Create widget template",
        description: "Requires `canWrite` permission.",
        requestBody: jsonBody(
          "#/components/schemas/CreateWidgetTemplateRequest",
        ),
        responses: {
          201: jsonResponse(
            "Template created",
            "#/components/schemas/WidgetTemplate",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/widget-templates/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      get: {
        tags: ["Widget Templates"],
        summary: "Get widget template",
        description: "Any template in the caller's tenant.",
        responses: {
          200: jsonResponse(
            "Widget template",
            "#/components/schemas/WidgetTemplate",
          ),
          401: R.unauthorized,
          404: R.notFound,
          500: R.serverError,
        },
      },
      put: {
        tags: ["Widget Templates"],
        summary: "Update widget template",
        description:
          "The template's creator or an admin, with `canWrite` permission; anyone else gets 403. " +
          "Access is checked before the body is read.",
        requestBody: jsonBody(
          "#/components/schemas/UpdateWidgetTemplateRequest",
        ),
        responses: {
          200: jsonResponse(
            "Updated template",
            "#/components/schemas/WidgetTemplate",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Widget Templates"],
        summary: "Delete widget template",
        description:
          "The template's creator or an admin, with `canWrite` permission; anyone else gets 403.",
        responses: {
          200: R.deleteSuccess,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },

    // ── MCP ───────────────────────────────────────────────────────────
    "/api/mcp": {
      post: {
        tags: ["MCP"],
        summary: "MCP server (JSON-RPC)",
        // Key only: the global default also offers CookieAuth, which this refuses.
        security: [{ BearerAuth: [] }],
        description:
          "Model Context Protocol, stateless Streamable HTTP with JSON answers. Five read-only tools: `ping`, `list_dashboards`, " +
          "`list_connections`, `get_schema`, `run_query`, plus the tenant's saved query tools. A reader's key has no `run_query`. " +
          "Key only: send `Authorization: Bearer nb_…`; a session cookie answers 401. " +
          "`GET` and `DELETE` answer 405.",
        responses: {
          // A JSON-RPC answer, not the {data, error, meta} envelope: no schema.
          200: { description: "A JSON-RPC answer" },
          401: R.unauthorized,
          405: { description: "Only `POST` is served" },
          500: R.serverError,
        },
      },
    },

    // ── API Keys ──────────────────────────────────────────────────────
    "/api/keys": {
      get: {
        tags: ["API Keys"],
        summary: "List API keys",
        description:
          "Returns the caller's own API keys, expired ones included, in no set order. Not paginated. Key hashes are never exposed.",
        responses: {
          200: jsonResponse("API key summaries", {
            type: "array",
            items: { $ref: "#/components/schemas/ApiKey" },
          }),
          401: R.unauthorized,
          500: R.serverError,
        },
      },
      post: {
        tags: ["API Keys"],
        summary: "Create API key",
        description:
          "Creates a new API key. The plaintext key (prefixed `nb_`) is returned **only once** in the response — " +
          "it cannot be retrieved again. Requires `canWrite` permission.",
        requestBody: jsonBody("#/components/schemas/CreateApiKeyRequest"),
        responses: {
          201: jsonResponse(
            "The created key, with its plaintext (shown only once)",
            "#/components/schemas/ApiKeyCreated",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
          503: bodyResponse(
            "API keys are unavailable: `API_KEY_HMAC_SECRET` is not configured. No `error.details`. " +
              "Answered to a cookie session, and only after the body validates. A request that sends a Bearer `nb_` key " +
              "answers 500 instead, before any other check, because the key cannot be hashed.",
            { $ref: "#/components/schemas/ErrorResponse" },
          ),
        },
      },
    },
    "/api/keys/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      delete: {
        tags: ["API Keys"],
        summary: "Revoke API key",
        description:
          "Permanently revokes one of your own API keys. Another user's key answers 404, for an admin too. " +
          "Requires `canWrite` permission.",
        responses: {
          200: jsonResponse(
            "Key revoked",
            "#/components/schemas/SuccessResult",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },

    // ── MCP tools ─────────────────────────────────────────────────────
    "/api/tools": {
      get: {
        tags: ["Tools"],
        // Browser only: the global default also offers a key, which these refuse.
        security: [{ CookieAuth: [] }],
        summary: "List MCP tools",
        description:
          "Every tool of the workspace, on or off, by name. Never the query text. " +
          "Admins and users with `canManageTools` only, and only in a signed-in browser session: " +
          "a request with an API key answers 403, a tool manager's too.",
        responses: {
          200: jsonResponse("Tools", {
            type: "array",
            items: { $ref: "#/components/schemas/McpTool" },
          }),
          401: R.unauthorized,
          403: R.forbidden,
          500: R.serverError,
        },
      },
      post: {
        tags: ["Tools"],
        // Browser only: the global default also offers a key, which these refuse.
        security: [{ CookieAuth: [] }],
        summary: "Publish a saved query as an MCP tool",
        description:
          "Makes a Widget Library template that has a query (not a form) callable as `saved_<slug>` at /api/mcp. " +
          "The tool is read-only: the query runs with read access, unchanged. " +
          "The connection must be one the caller can use, of the kind the query is written for. " +
          "A refusal pinned to one field answers 400 with `error.details.field` (`slug`, `templateId`, `connectionId`). " +
          "Admins and users with `canManageTools` only, in a browser session; an API key answers 403.",
        requestBody: jsonBody("#/components/schemas/CreateMcpToolRequest"),
        responses: {
          201: jsonResponse(
            "The created tool",
            "#/components/schemas/McpToolRecord",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
    },
    "/api/tools/{id}": {
      parameters: [{ $ref: "#/components/parameters/IdPath" }],
      patch: {
        tags: ["Tools"],
        // Browser only: the global default also offers a key, which these refuse.
        security: [{ CookieAuth: [] }],
        summary: "Change an MCP tool",
        description:
          "Changes the description, connection, database, parameter types or whether the tool is on. " +
          "The name is not editable. A tool on a connection the caller cannot use answers 403. " +
          "Admins and users with `canManageTools` only, in a browser session; an API key answers 403.",
        requestBody: jsonBody("#/components/schemas/UpdateMcpToolRequest"),
        responses: {
          200: jsonResponse(
            "The changed tool",
            "#/components/schemas/McpToolRecord",
          ),
          400: R.badRequest,
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          413: R.tooLarge,
          500: R.serverError,
        },
      },
      delete: {
        tags: ["Tools"],
        // Browser only: the global default also offers a key, which these refuse.
        security: [{ CookieAuth: [] }],
        summary: "Delete an MCP tool",
        description:
          "Removes the tool from the next `tools/list`. The saved query stays in the library. " +
          "Admins and users with `canManageTools` only, in a browser session; an API key answers 403.",
        responses: {
          200: jsonResponse(
            "Tool deleted",
            "#/components/schemas/SuccessResult",
          ),
          401: R.unauthorized,
          403: R.forbidden,
          404: R.notFound,
          500: R.serverError,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      BearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "API Key",
        description:
          "API key prefixed with `nb_`. Obtain from Settings → API Keys.",
      },
      CookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "next-auth.session-token",
        description: "Session cookie set by the browser after signing in.",
      },
    },
    parameters: {
      IdPath: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string" },
        description: "Resource identifier",
      },
      LimitParam: {
        name: "limit",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 1, maximum: 1000, default: 25 },
        description:
          "Maximum number of rows to return, read as a leading integer (2.5 → 2). No number, or below 1, counts as 25; above 1000 counts as 1000. Out-of-range values are clamped, never rejected.",
      },
      OffsetParam: {
        name: "offset",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 0, default: 0 },
        description:
          "Number of rows to skip. Combine with `limit` to page through results. Read as a leading integer (2.5 → 2). No number, or below 0, counts as 0; it is never rejected.",
      },
      QueryPriorityHeader: {
        name: "x-query-priority",
        in: "header",
        required: false,
        schema: { type: "integer", enum: [1, 2, 3], default: 2 },
        description:
          "Scheduler tier: 1 interactive, 2 load, 3 refresh. Anything else counts as 2. " +
          `A 3 is shed with a 503 once the connection's queue is ${SCHEDULER_DEFAULTS.shedThreshold * 100}% full (\`QUERY_SHED_THRESHOLD\`).`,
      },
      RequestIdHeader: {
        name: "x-request-id",
        in: "header",
        required: false,
        schema: { type: "string" },
        description:
          "Correlation id for the request's logs. The server uses the one sent, or makes one, and echoes it on the response " +
          "(all but the HTTP-to-HTTPS redirect, which is answered before the id is set).",
      },
    },
    responses: {
      Unauthorized: bodyResponse(
        "Not authenticated: no session and no valid API key. The proxy answers " +
          "a request with neither before any handler runs, in the same envelope (#1982).",
        { $ref: "#/components/schemas/ErrorResponse" },
      ),
      Forbidden: bodyResponse(
        "Insufficient permissions, or a change to data from a session that " +
          "must change its password first.",
        { $ref: "#/components/schemas/ErrorResponse" },
      ),
      NotFound: bodyResponse("Resource not found", {
        $ref: "#/components/schemas/ErrorResponse",
      }),
      BadRequest: bodyResponse("Validation error", {
        $ref: "#/components/schemas/ErrorResponse",
      }),
      ServerError: bodyResponse("Internal server error", {
        $ref: "#/components/schemas/ErrorResponse",
      }),
      DeleteSuccess: jsonResponse(
        "Resource deleted",
        "#/components/schemas/DeletedResult",
      ),
      PayloadTooLarge: bodyResponse(
        `The request body is over ${PROXY_BODY_LIMIT_BYTES / 1024 / 1024} MiB, judged by its declared \`Content-Length\` before it is read. ` +
          "A larger body sent without a length is cut off and answers 400.",
        { $ref: "#/components/schemas/ErrorResponse" },
      ),
      QueryTimeout: bodyResponse(
        "The statement ran out of time on the database (`QUERY_TIMEOUT`). `error.details.afterSeconds`, when present, " +
          "is how long it ran. No `Retry-After`: the same statement would run again and time out again.",
        { $ref: "#/components/schemas/ErrorResponse" },
      ),
      ServiceUnavailable: {
        ...bodyResponse(
          "Not served now: worth retrying a read; for a write, see the operation. `error.details.reason` says why: the " +
            'connection\'s scheduler queue is full (`"queue_full"`, `Retry-After: 2`), the request was priority 3 and was ' +
            'shed under load (`"shed"`, `Retry-After: 2`), it waited too long in the queue and never started ' +
            '(`"queue_timeout"`, `Retry-After: 5`), or the connector judged a failure transient, such as a dropped ' +
            'connection (`"transient"`, `Retry-After: 3`). A transient failure that is also a network or credentials ' +
            "failure answers 502 instead, and a query timeout 504.",
          { $ref: "#/components/schemas/ErrorResponse" },
        ),
        headers: { "Retry-After": RETRY_AFTER },
      },
      QueryError: bodyResponse(
        "The connector judged the caller's statement itself at fault (`QUERY_ERROR`): a syntax error, a missing column " +
          "or table, a value of the wrong type; on `/api/query`, a write that read-only execution stopped, with " +
          "`error.details.blockedWrite: true`. `error.message` is the driver's message, sanitized, except on " +
          "`/api/query/write`, which answers its fallback message. Retrying fails the same way, so there is no " +
          "`Retry-After`. An error the connector does not recognise answers 500 instead.",
        { $ref: "#/components/schemas/ErrorResponse" },
      ),
      ConnectorUnavailable: bodyResponse(
        "The connector cannot use the connection: `error.details.reason` is `network` (the host cannot be reached: a refused " +
          "port, an unresolved name, an unroutable or timed-out host) or `auth_failed` (the database refused the credentials). " +
          `No \`Retry-After\`. For up to ${DEAD_CONNECTOR_TTL_MS / 1000} seconds after the first such failure the server answers ` +
          "this same 502 for that connection without dialling it again (per tenant, per server process), so retrying within " +
          "that window returns it again. A passing connection test, or editing or deleting the connection, ends the window early.",
        { $ref: "#/components/schemas/ErrorResponse" },
      ),
    },
    schemas: {
      ErrorResponse: {
        type: "object",
        description: "The body of every error a handler answers (`apiError`).",
        required: ["data", "error", "meta"],
        properties: {
          data: {
            type: "object",
            nullable: true,
            description: "Always null on an error.",
          },
          error: { $ref: "#/components/schemas/EnvelopeError" },
          meta: {
            type: "object",
            nullable: true,
            description: "Always null on an error.",
          },
        },
      },
      SuccessResult: {
        type: "object",
        required: ["success"],
        properties: { success: { type: "boolean", enum: [true] } },
      },
      DeletedResult: {
        type: "object",
        required: ["deleted"],
        properties: { deleted: { type: "boolean", enum: [true] } },
      },
      PaginationMeta: {
        type: "object",
        description:
          "Pagination metadata returned by every list endpoint. `total` counts every row matching the query's filters, before limit and offset.",
        required: ["total", "limit", "offset"],
        properties: {
          total: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 1000 },
          offset: { type: "integer", minimum: 0 },
        },
      },
      EnvelopeError: {
        type: "object",
        required: ["code", "message"],
        properties: {
          code: { type: "string", enum: API_ERROR_CODES },
          message: { type: "string" },
          details: {
            type: "object",
            additionalProperties: true,
            description:
              "Present on some errors: `fields` on a config validation error, `blockedWrite` on a blocked write, `column` on a NOT NULL violation, `reason` on a 502, a 503 or a provider 504, `afterSeconds` on a 504, `usage` on a 409 from deleting a connection still in use.",
          },
        },
      },
      ConnectorField: {
        type: "object",
        description: "One value a connector reads from a connection's config.",
        required: ["key", "label", "type", "group"],
        properties: {
          key: { type: "string", description: "Key in the stored config." },
          label: { type: "string" },
          type: {
            type: "string",
            enum: ["text", "password", "number", "select", "boolean", "uri"],
          },
          group: { type: "string", enum: ["connection", "advanced"] },
          required: { type: "boolean" },
          placeholder: { type: "string" },
          description: { type: "string" },
          options: {
            type: "array",
            description: "`select` only.",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                value: { type: "string" },
              },
            },
          },
          min: { type: "integer", description: "`number` only." },
          max: { type: "integer", description: "`number` only." },
          unit: { type: "string", description: "`number` only, e.g. `ms`." },
          protocols: {
            type: "array",
            description: "`uri` only — accepted schemes, with the colon.",
            items: { type: "string" },
          },
        },
      },
      ConnectorDescriptor: {
        type: "object",
        required: ["type", "label", "category", "fields"],
        properties: {
          type: {
            type: "string",
            description: "The value a connection's `type` holds.",
          },
          label: { type: "string" },
          category: {
            type: "string",
            enum: ["database", "graph", "api", "file"],
          },
          iconSvg: {
            type: "string",
            description:
              "SVG markup, at most 16 KB. Render it as an image, never as DOM.",
          },
          queryLanguage: {
            type: "string",
            description: "Editor language key. Absent means plain text.",
          },
          supportsGraphData: { type: "boolean" },
          graphExpansion: {
            type: "object",
            description:
              "How the graph chart expands a node: a read query in the connector's own language, and the parameter it binds the node's id to. Absent means no Expand.",
            required: ["query", "nodeIdParam"],
            properties: {
              query: { type: "string" },
              nodeIdParam: { type: "string" },
            },
          },
          supportsWrite: { type: "boolean" },
          fields: {
            type: "array",
            items: { $ref: "#/components/schemas/ConnectorField" },
          },
        },
      },
      ConnectionSummary: {
        type: "object",
        description:
          "The columns every connection response carries; PATCH /api/connections/{id} sends exactly these.",
        required: ["id", "name", "type", "createdAt", "updatedAt"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          type: {
            type: "string",
            description:
              "A registered connector type. GET /api/connectors lists the installed ones.",
          },
          createdAt: { type: "string", format: "date-time", nullable: true },
          updatedAt: { type: "string", format: "date-time", nullable: true },
        },
      },
      ConnectionVisibility: {
        type: "string",
        enum: ["private", "shared"],
        description:
          "`private`: only the owner and admins may use it directly. A dashboard that names it still grants access through it: its " +
          "viewers may run that dashboard's saved queries, its editors any read query. `shared`: every user in the tenant may query it " +
          "and build on it. Only the owner may edit it; an admin may also delete it.",
      },
      ConnectionCreated: {
        allOf: [
          { $ref: "#/components/schemas/ConnectionSummary" },
          {
            type: "object",
            required: ["allowPerCardDb"],
            properties: {
              allowPerCardDb: {
                type: "boolean",
                description:
                  "Whether a widget may run on a database other than the connection's default. No route sets it, so it is always true.",
              },
            },
          },
        ],
      },
      ConnectionListItem: {
        allOf: [
          { $ref: "#/components/schemas/ConnectionCreated" },
          {
            type: "object",
            required: [
              "visibility",
              "isOwner",
              "widgetCount",
              "displayAddress",
            ],
            properties: {
              visibility: { $ref: "#/components/schemas/ConnectionVisibility" },
              displayAddress: {
                type: "string",
                nullable: true,
                description:
                  "Secret-free scheme://host:port (/ database), stored on save. Null for a connection saved before it existed.",
              },
              widgetCount: {
                type: "integer",
                description:
                  "Widgets using it on dashboards the caller can see.",
              },
              isOwner: {
                type: "boolean",
                description:
                  "Whether the caller owns it. The owner's id is never sent.",
              },
            },
          },
        ],
      },
      ConnectionDetail: {
        description:
          "`config` holds the connector's declared non-secret fields that are set, plus `maxRows` when one is stored. It is left out when the stored config cannot be decrypted or its connector is no longer installed.",
        allOf: [
          { $ref: "#/components/schemas/ConnectionSummary" },
          {
            type: "object",
            required: ["visibility", "isOwner"],
            properties: {
              visibility: { $ref: "#/components/schemas/ConnectionVisibility" },
              isOwner: {
                type: "boolean",
                description:
                  "Whether the caller owns it. The owner's id is never sent.",
              },
              config: { $ref: "#/components/schemas/ConnectionConfig" },
            },
          },
        ],
      },
      ConnectionUsage: {
        type: "object",
        description:
          "Where widgets still use a connection, counted over the dashboards the caller can see.",
        required: ["widgetCount", "dashboards"],
        properties: {
          widgetCount: { type: "integer", minimum: 0 },
          dashboards: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "name", "widgetCount"],
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                widgetCount: { type: "integer", minimum: 1 },
              },
            },
          },
        },
      },
      CreateConnectionRequest: {
        type: "object",
        required: ["name", "type", "config"],
        properties: {
          name: {
            type: "string",
            minLength: 1,
            example: "Production analytics",
          },
          type: {
            type: "string",
            minLength: 1,
            description:
              "A registered connector type. GET /api/connectors lists the installed ones.",
          },
          config: { $ref: "#/components/schemas/ConnectionConfig" },
        },
      },
      UpdateConnectionRequest: {
        type: "object",
        description:
          "Send at least one of name, config or visibility, or the answer is 400. Only an admin may send visibility (403 otherwise).",
        anyOf: [
          { required: ["name"] },
          { required: ["config"] },
          { required: ["visibility"] },
        ],
        properties: {
          name: { type: "string", minLength: 1 },
          config: { $ref: "#/components/schemas/ConnectionConfig" },
          visibility: { $ref: "#/components/schemas/ConnectionVisibility" },
        },
      },
      ConnectionConfig: {
        type: "object",
        description:
          "The connector's config bag. Its keys, which of them are required and each one's constraints are the `fields` of that connector's descriptor (`GET /api/connectors`). The bag is validated against them — a violation is a 400 whose `error.details.fields` maps each field to its message — and a key the descriptor does not declare is dropped before the config is stored. A `password`-typed field is a secret: it is never returned, and on update one left blank or out keeps its stored value. `maxRows` is NeoBoard's own key.",
        additionalProperties: true,
        properties: {
          maxRows: {
            type: "integer",
            minimum: MAX_ROWS_BOUNDS.min,
            maximum: MAX_ROWS_BOUNDS.max,
            description: `Row cap for query results on this connection, the rows a write returns included. Default ${DEFAULT_MAX_ROWS}.`,
          },
        },
      },
      ConnectionTestResult: {
        type: "object",
        description:
          "A connection test's verdict. A failed test is still HTTP 200: `success` is false, and `code` and `error` say why. " +
          "Both are present exactly when `success` is false.",
        required: ["success"],
        properties: {
          success: { type: "boolean" },
          code: {
            type: "string",
            enum: [
              "auth_failed",
              "network",
              "bad_uri",
              "container_loopback",
              "unknown",
              "decrypt_failed",
            ],
            description:
              "Why the test failed. `container_loopback`: the host could not be reached, the connection's `uri` points at a " +
              "loopback host, and the server runs inside a container. " +
              "`unknown`: no classifiable reason, including a probe the server could not run. `decrypt_failed` (saved-" +
              "connection test only): the stored credentials cannot be decrypted with the current key; re-enter them.",
          },
          error: {
            type: "string",
            description:
              "A message safe to display, with credentials redacted.",
          },
        },
      },
      TestInlineRequest: {
        type: "object",
        required: ["type", "config"],
        properties: {
          type: {
            type: "string",
            minLength: 1,
            description:
              "A registered connector type. GET /api/connectors lists the installed ones.",
          },
          config: { $ref: "#/components/schemas/ConnectionConfig" },
        },
      },
      OntologyTerm: {
        type: "object",
        required: [
          "kind",
          "key",
          "parentKey",
          "displayName",
          "description",
          "hidden",
          "orphaned",
        ],
        properties: {
          kind: {
            type: "string",
            enum: ["entity", "relationship", "property"],
          },
          key: {
            type: "string",
            description:
              "The name the connector reports; stable across a refresh.",
          },
          parentKey: {
            type: "string",
            description:
              "Empty for an entity or a relationship. For a property, `entity:<key>` or `relationship:<key>` of the term it belongs to.",
          },
          type: {
            type: "string",
            description:
              "A property's type, exactly as the connector reports it.",
          },
          primaryKey: {
            type: "boolean",
            description: "A property that is part of its entity's primary key.",
          },
          joins: {
            type: "array",
            description:
              "A relationship's endpoints. One term per relationship: a graph relationship type (one pair for each entity pair it joins) or a SQL foreign key (one pair, keyed `table(columns)->refTable(refColumns)`).",
            items: {
              type: "object",
              required: ["from", "to"],
              properties: {
                from: { type: "string" },
                to: { type: "string" },
                fromColumns: {
                  type: "array",
                  items: { type: "string" },
                  description: "A table join's columns on the source side.",
                },
                toColumns: {
                  type: "array",
                  items: { type: "string" },
                  description: "A table join's columns on the referenced side.",
                },
              },
            },
          },
          displayName: { type: "string", maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
          hidden: { type: "boolean" },
          orphaned: {
            type: "boolean",
            description:
              "Stored, but the connection no longer reports the term. Worked out on each read.",
          },
        },
      },
      OntologyTerms: {
        type: "object",
        required: ["terms"],
        properties: {
          terms: {
            type: "array",
            items: { $ref: "#/components/schemas/OntologyTerm" },
          },
          tooLargeTerms: {
            type: "integer",
            description:
              "Present only when the model is too large to send to the AI provider: the number of terms it would hold. The editor's chat is off then.",
          },
        },
      },
      ConceptSide: {
        type: "object",
        required: ["connectionId", "entityKey", "keyPropertyKey"],
        properties: {
          connectionId: { type: "string" },
          entityKey: {
            type: "string",
            description: "The entity's term key, as the connection reports it.",
          },
          keyPropertyKey: {
            type: "string",
            description: "The key property's term key, under that entity.",
          },
          missing: {
            type: "string",
            nullable: true,
            enum: ["entity", "keyProperty", null],
            description: "What the connection no longer reports. Read only.",
          },
        },
      },
      ConceptRequest: {
        type: "object",
        required: ["name", "parameter", "sides"],
        properties: {
          name: { type: "string", maxLength: 200 },
          parameter: {
            type: "string",
            maxLength: 100,
            pattern: String.raw`^\w+$`,
          },
          description: { type: "string", maxLength: 2000, default: "" },
          sides: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: { $ref: "#/components/schemas/ConceptSide" },
          },
        },
      },
      Concept: {
        type: "object",
        required: ["id", "name", "parameter", "description", "sides"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          parameter: { type: "string" },
          description: { type: "string" },
          sides: {
            type: "array",
            items: { $ref: "#/components/schemas/ConceptSide" },
          },
        },
      },
      Concepts: {
        type: "object",
        required: ["concepts"],
        properties: {
          concepts: {
            type: "array",
            items: { $ref: "#/components/schemas/Concept" },
          },
        },
      },
      OntologyFile: {
        type: "object",
        required: ["format", "version", "connections", "concepts"],
        properties: {
          format: { type: "string", enum: ["neoboard-ontology"] },
          version: { type: "integer", enum: [1] },
          connections: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "name", "terms"],
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                terms: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["kind", "key", "parentKey"],
                    properties: {
                      kind: {
                        type: "string",
                        enum: ["entity", "relationship", "property"],
                      },
                      key: { type: "string" },
                      parentKey: { type: "string" },
                      displayName: { type: "string", maxLength: 200 },
                      description: { type: "string", maxLength: 2000 },
                      hidden: { type: "boolean" },
                    },
                  },
                },
              },
            },
          },
          concepts: {
            type: "array",
            items: { $ref: "#/components/schemas/OntologyFileConcept" },
          },
        },
      },
      OntologyFileConcept: {
        type: "object",
        required: ["name", "parameter", "sides"],
        description:
          "A concept in the file. Unlike a created concept it may have no sides: an admin's export keeps a concept whose sides are all on connections no one can use.",
        properties: {
          name: { type: "string", maxLength: 200 },
          parameter: {
            type: "string",
            maxLength: 100,
            pattern: String.raw`^\w+$`,
          },
          description: { type: "string", maxLength: 2000, default: "" },
          sides: {
            type: "array",
            maxItems: 50,
            items: { $ref: "#/components/schemas/ConceptSide" },
          },
        },
      },
      OntologyImportRequest: {
        type: "object",
        required: ["payload"],
        properties: {
          payload: { $ref: "#/components/schemas/OntologyFile" },
          connectionMapping: {
            type: "object",
            additionalProperties: { type: "string" },
            description: "File connection id to local connection id.",
          },
          apply: { type: "boolean", default: false },
        },
      },
      OntologyImportResult: {
        type: "object",
        required: ["applied", "preview"],
        properties: {
          applied: { type: "boolean" },
          preview: {
            type: "object",
            properties: {
              terms: {
                type: "object",
                additionalProperties: { type: "integer" },
              },
              concepts: {
                type: "object",
                additionalProperties: { type: "integer" },
              },
              items: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    id: {
                      type: "string",
                      description:
                        "Stable key of the item within the preview (a JSON array string).",
                    },
                    kind: { type: "string", enum: ["term", "concept"] },
                    label: { type: "string" },
                    status: { type: "string", enum: ["new", "changed"] },
                    orphaned: { type: "boolean" },
                  },
                },
              },
              skipped: {
                type: "array",
                description:
                  "What the import leaves out, named from the file's own data: a concept, or one side of a concept on a connection that is not mapped.",
                items: {
                  type: "object",
                  properties: {
                    kind: {
                      type: "string",
                      enum: ["concept", "side"],
                    },
                    label: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
      OntologyTermsRequest: {
        type: "object",
        required: ["terms"],
        properties: {
          terms: {
            type: "array",
            maxItems: 1000,
            items: {
              type: "object",
              required: ["kind", "key"],
              properties: {
                kind: {
                  type: "string",
                  enum: ["entity", "relationship", "property"],
                },
                key: { type: "string" },
                parentKey: { type: "string", default: "" },
                displayName: { type: "string", maxLength: 200 },
                description: { type: "string", maxLength: 2000 },
                hidden: { type: "boolean" },
                remove: {
                  type: "boolean",
                  description:
                    "Deletes the term's stored meaning. The only thing accepted for a key the connection no longer reports.",
                },
              },
            },
          },
        },
      },
      // nullable sits on the component: OpenAPI 3.0 ignores siblings of a $ref.
      DatabaseSchema: {
        type: "object",
        nullable: true,
        description:
          "What the connection's connector reports about its database. Which keys are present is the connector's choice: " +
          "a graph connector sends `labels`, `relationshipTypes`, `relationshipPatterns`, `nodeProperties` and " +
          "`relProperties`; a relational one sends `tables`, each with its `primaryKey` and `foreignKeys`. Null when the connection's connector has no schema introspection or is no longer installed.",
        required: ["type"],
        properties: {
          type: {
            type: "string",
            description: "The connector type that produced this schema.",
          },
          labels: { type: "array", items: { type: "string" } },
          relationshipTypes: { type: "array", items: { type: "string" } },
          relationshipPatterns: {
            type: "array",
            description:
              "The labels each relationship type joins, one entry per label pair (a node with several labels gives a pair per label).",
            items: {
              type: "object",
              required: ["type", "from", "to"],
              properties: {
                type: { type: "string" },
                from: { type: "string" },
                to: { type: "string" },
              },
            },
          },
          nodeProperties: {
            type: "object",
            description:
              "Properties seen per node type, keyed by the plain type name. A node with several labels is listed under each of them.",
            additionalProperties: {
              type: "array",
              items: { $ref: "#/components/schemas/SchemaProperty" },
            },
          },
          relProperties: {
            type: "object",
            description:
              "Properties seen per relationship type, keyed by the plain type name.",
            additionalProperties: {
              type: "array",
              items: { $ref: "#/components/schemas/SchemaProperty" },
            },
          },
          tables: {
            type: "array",
            items: { $ref: "#/components/schemas/SchemaTable" },
          },
        },
      },
      SchemaProperty: {
        type: "object",
        required: ["name", "type"],
        properties: {
          name: {
            type: "string",
            nullable: true,
            description:
              "Null on the entry a connector may report for a type with no properties.",
          },
          type: { type: "string" },
        },
      },
      SchemaTable: {
        type: "object",
        required: ["name", "columns"],
        properties: {
          name: { type: "string" },
          columns: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "type", "nullable"],
              properties: {
                name: { type: "string" },
                type: { type: "string" },
                nullable: { type: "boolean" },
              },
            },
          },
          primaryKey: {
            type: "array",
            items: { type: "string" },
            description:
              "Primary key columns in key order; empty when the table has none.",
          },
          foreignKeys: {
            type: "array",
            items: {
              type: "object",
              required: ["columns", "refTable", "refColumns"],
              properties: {
                columns: { type: "array", items: { type: "string" } },
                refTable: {
                  type: "string",
                  description: "`table` in `public`, otherwise `schema.table`.",
                },
                refColumns: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      },
      Dashboard: {
        type: "object",
        description:
          "A dashboard row as stored. Create, update and duplicate send it whole.",
        required: [
          "id",
          "userId",
          "tenantId",
          "name",
          "description",
          "tags",
          "layoutJson",
          "version",
          "isPublic",
          "createdAt",
          "updatedAt",
          "updatedBy",
        ],
        properties: {
          id: { type: "string" },
          userId: { type: "string", description: "The owner's user id." },
          tenantId: { type: "string" },
          name: { type: "string" },
          description: { type: "string", nullable: true },
          tags: {
            ...TAGS_SCHEMA,
            description:
              "Labels the list filters by. Trimmed, with empty entries and case-insensitive duplicates dropped; the same for everyone who can see the dashboard.",
          },
          layoutJson: {
            type: "object",
            nullable: true,
            additionalProperties: true,
            description:
              "The layout as stored: `{ version: 2, pages, settings? }`.",
          },
          version: {
            type: "integer",
            minimum: 1,
            description:
              "Optimistic-lock counter. Every PUT that writes a field, and every connection re-assignment that rewrites its widgets, adds one; send it back as `expectedVersion`. A PUT whose only field is an editor's re-sent `isPublic` writes nothing and adds none.",
          },
          isPublic: { type: "boolean", nullable: true },
          createdAt: { type: "string", format: "date-time", nullable: true },
          updatedAt: { type: "string", format: "date-time", nullable: true },
          updatedBy: {
            type: "string",
            nullable: true,
            description:
              "Id of the user who saved it last; null once that user is deleted.",
          },
        },
      },
      DashboardSummary: {
        type: "object",
        description:
          "A GET /api/dashboards item. It carries the owner's display name, never an owner id, tenant, layout or version.",
        required: [
          "id",
          "name",
          "description",
          "tags",
          "isPublic",
          "createdAt",
          "updatedAt",
          "updatedByName",
          "ownerName",
          "shared",
          "role",
          "widgetCount",
          "pageCount",
          "shareCount",
        ],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          description: { type: "string", nullable: true },
          tags: {
            ...TAGS_SCHEMA,
            description:
              "Labels the list filters by. Trimmed, with empty entries and case-insensitive duplicates dropped; the same for everyone who can see the dashboard.",
          },
          isPublic: { type: "boolean", nullable: true },
          createdAt: { type: "string", format: "date-time", nullable: true },
          updatedAt: { type: "string", format: "date-time", nullable: true },
          updatedByName: { type: "string", nullable: true },
          ownerName: { type: "string", nullable: true },
          shared: {
            type: "boolean",
            description:
              "True when a share names the caller. A public dashboard nobody shared with them is false, " +
              "whatever the role says.",
          },
          role: {
            type: "string",
            enum: ["owner", "editor", "viewer", "admin"],
            description:
              "The caller's role. An admin gets `owner` on their own dashboards and `admin` on the rest; " +
              "a public dashboard a non-admin neither owns nor is shared on is `viewer`.",
          },
          widgetCount: { type: "integer", minimum: 0 },
          pageCount: { type: "integer", minimum: 0 },
          shareCount: {
            type: "integer",
            minimum: 0,
            description:
              "People the dashboard is shared with in the caller's tenant: distinct share rows' users, " +
              "the owner and the public flag not counted.",
          },
        },
      },
      DashboardDetail: {
        allOf: [
          { $ref: "#/components/schemas/Dashboard" },
          {
            type: "object",
            required: [
              "role",
              "updatedByName",
              "connectorCapabilities",
              "connectionNames",
              "unusableConnectionIds",
            ],
            properties: {
              role: {
                type: "string",
                enum: ["owner", "editor", "viewer", "admin"],
                description:
                  "The caller's access. An admin is always `admin`, on their own dashboards too; " +
                  "a public dashboard a non-admin neither owns nor is shared on is `viewer`.",
              },
              updatedByName: { type: "string", nullable: true },
              connectionNames: {
                type: "object",
                description:
                  "The name of each connection the layout names, keyed by connection id, for the line under a widget title. " +
                  "The name only, never its config, host or user, so it is sent to anyone who can open the dashboard.",
                additionalProperties: { type: "string" },
              },
              unusableConnectionIds: {
                type: "array",
                items: { type: "string" },
                description:
                  "The connection ids, among those the layout names, that the caller cannot use directly. " +
                  "Graph expansion runs on the caller's own right to a connection, so the client offers it " +
                  "on these only to someone who can edit the dashboard. Ids from this layout only.",
              },
              connectorCapabilities: {
                type: "object",
                description:
                  "What the connector behind each connection the layout names can do, keyed by connection id. " +
                  "Capability flags only, never the connection's config, so it is sent to anyone who can open the dashboard. " +
                  "A connection that is deleted, or whose connector is not installed, is left out.",
                additionalProperties: {
                  type: "object",
                  required: ["supportsGraphData", "supportsWrite"],
                  properties: {
                    supportsGraphData: { type: "boolean" },
                    supportsWrite: { type: "boolean" },
                  },
                },
              },
            },
          },
        ],
      },
      CreateDashboardRequest: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1, example: "Sales Overview" },
          description: { type: "string" },
        },
      },
      UpdateDashboardRequest: {
        type: "object",
        additionalProperties: false,
        description:
          "At least one of name, description, tags, layoutJson or isPublic; expectedVersion alone, or any other key, is refused (400).",
        anyOf: [
          { required: ["name"] },
          { required: ["description"] },
          { required: ["tags"] },
          { required: ["layoutJson"] },
          { required: ["isPublic"] },
        ],
        properties: {
          name: { type: "string", minLength: 1 },
          description: { type: "string" },
          tags: {
            ...TAGS_SCHEMA,
            description:
              "Labels the list filters by. Trimmed, with empty entries and case-insensitive duplicates dropped; the same for everyone who can see the dashboard.",
          },
          isPublic: {
            type: "boolean",
            description:
              "Only the owner or an admin may change it (403). Anyone else may re-send the stored value: it is not " +
              "written, and when no other field (name, description, tags, layoutJson) is sent the stored dashboard is answered as it is and `version` is not bumped.",
          },
          layoutJson: {
            type: "object",
            description:
              "Unknown keys on a widget are kept; unknown keys on the layout, a page, a grid item or settings are accepted but dropped.",
            required: ["version", "pages"],
            properties: {
              version: { type: "integer", enum: [2] },
              pages: {
                type: "array",
                minItems: 1,
                items: {
                  type: "object",
                  required: ["id", "title", "widgets", "gridLayout"],
                  properties: {
                    id: { type: "string" },
                    title: { type: "string", minLength: 1 },
                    widgets: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["id", "chartType", "connectionId", "query"],
                        additionalProperties: true,
                        properties: {
                          id: { type: "string" },
                          chartType: { type: "string" },
                          connectionId: { type: "string" },
                          query: { type: "string" },
                          params: {
                            type: "object",
                            additionalProperties: true,
                          },
                          settings: {
                            type: "object",
                            additionalProperties: true,
                          },
                        },
                      },
                    },
                    gridLayout: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["i", "x", "y", "w", "h"],
                        properties: {
                          i: { type: "string" },
                          x: { type: "number" },
                          y: { type: "number" },
                          w: { type: "number" },
                          h: { type: "number" },
                        },
                      },
                    },
                  },
                },
              },
              settings: {
                type: "object",
                properties: {
                  autoRefresh: { type: "boolean" },
                  refreshIntervalSeconds: { type: "number", minimum: 5 },
                  locale: {
                    type: "string",
                    description:
                      "BCP 47 tag (for example it-IT) that every reader sees numbers and dates in. Unset reads as en-US.",
                    example: "it-IT",
                  },
                },
              },
            },
          },
          expectedVersion: {
            type: "integer",
            minimum: 1,
            description:
              "Optimistic lock: the `version` last read. A mismatch answers 409. A save with layoutJson is pinned to " +
              "the version the server read even without it.",
          },
        },
      },
      DashboardLayout: {
        type: "object",
        description:
          "A version-2 dashboard layout: pages of widgets and their grid positions. Unknown keys on a page, widget or grid item are kept.",
        required: ["version", "pages"],
        properties: {
          version: { type: "integer", enum: [2] },
          pages: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "title", "widgets", "gridLayout"],
              additionalProperties: true,
              properties: {
                id: { type: "string" },
                title: { type: "string" },
                widgets: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["id", "chartType", "connectionId", "query"],
                    additionalProperties: true,
                    properties: {
                      id: { type: "string" },
                      chartType: { type: "string" },
                      connectionId: {
                        type: "string",
                        description:
                          "In a file: a key of the file's `connections`, or empty for a widget with no connection.",
                      },
                      query: { type: "string" },
                      params: { type: "object", additionalProperties: true },
                      settings: {
                        type: "object",
                        additionalProperties: true,
                        description:
                          "Chart options belong under `settings.chartOptions`. Importing a NeoBoard file refuses the known " +
                          "chart-option keys at the settings root and checks the shape of `settings.stylingConfig` and " +
                          "`settings.conditionalFormatting`.",
                      },
                      database: { type: "string" },
                      allowWrites: { type: "boolean" },
                      templateId: { type: "string" },
                      templateSyncedAt: { type: "string", format: "date-time" },
                    },
                  },
                },
                gridLayout: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["i", "x", "y", "w", "h"],
                    additionalProperties: true,
                    properties: {
                      i: { type: "string", description: "The widget id." },
                      x: { type: "number" },
                      y: { type: "number" },
                      w: { type: "number" },
                      h: { type: "number" },
                    },
                  },
                },
              },
            },
          },
          settings: {
            type: "object",
            additionalProperties: true,
            properties: {
              autoRefresh: { type: "boolean" },
              refreshIntervalSeconds: { type: "number" },
              locale: { type: "string" },
            },
          },
        },
      },
      DashboardExport: {
        type: "object",
        description:
          "A NeoBoard dashboard export, as GET /api/dashboards/{id}/export sends it. A widget's `connectionId` is a key of " +
          "`connections`, or empty for a widget with no connection.",
        required: [
          "formatVersion",
          "exportedAt",
          "dashboard",
          "connections",
          "layout",
        ],
        properties: {
          formatVersion: { type: "integer", enum: [1] },
          exportedAt: { type: "string", format: "date-time" },
          dashboard: {
            type: "object",
            required: ["name", "description"],
            properties: {
              name: { type: "string" },
              description: { type: "string", nullable: true },
              tags: {
                ...TAGS_SCHEMA,
                description:
                  "Labels the list filters by. Trimmed, with empty entries and case-insensitive duplicates dropped; the same for everyone who can see the dashboard.",
              },
            },
          },
          connections: {
            type: "object",
            description:
              "Export key (`conn_0`, `conn_1`, … in first-use order) → the source connection's name and connector type. " +
              "Only connections a widget uses appear.",
            additionalProperties: {
              type: "object",
              required: ["name", "type"],
              properties: {
                name: { type: "string" },
                type: {
                  type: "string",
                  description: "A registered connector type.",
                },
              },
            },
          },
          layout: { $ref: "#/components/schemas/DashboardLayout" },
        },
      },
      DashboardImportFile: {
        type: "object",
        description:
          "A NeoBoard export as the import reads it: what the export sends, except that `dashboard.description` may be " +
          "left out and `exportedAt` is any string. `connections` must be there but is not read: `connectionMapping` and " +
          "`skippedConnections` decide each widget's connection, and a key in neither stays as the widget's `connectionId`. " +
          "Widget settings are checked: no chart options at the settings root, and `stylingConfig` and " +
          "`conditionalFormatting` must be well formed, so an older export that breaks either rule can fail to import.",
        required: [
          "formatVersion",
          "exportedAt",
          "dashboard",
          "connections",
          "layout",
        ],
        properties: {
          formatVersion: { type: "integer", enum: [1] },
          exportedAt: { type: "string" },
          dashboard: {
            type: "object",
            required: ["name"],
            properties: {
              name: { type: "string", minLength: 1 },
              description: { type: "string", nullable: true },
              tags: {
                ...TAGS_SCHEMA,
                description:
                  "Labels the list filters by. Trimmed, with empty entries and case-insensitive duplicates dropped; the same for everyone who can see the dashboard.",
              },
            },
          },
          connections: {
            type: "object",
            additionalProperties: {
              type: "object",
              required: ["name", "type"],
              properties: {
                name: { type: "string" },
                type: { type: "string" },
              },
            },
          },
          layout: { $ref: "#/components/schemas/DashboardLayout" },
        },
      },
      NeoDashDashboard: {
        type: "object",
        description:
          "A NeoDash dashboard file, converted on import: recognised by a non-empty `pages` array whose every page has a `reports` array.",
        required: ["pages"],
        additionalProperties: true,
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          version: { type: "string" },
          pages: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              required: ["reports"],
              additionalProperties: true,
              properties: {
                title: { type: "string" },
                reports: {
                  type: "array",
                  items: { type: "object", additionalProperties: true },
                },
              },
            },
          },
          settings: { type: "object", additionalProperties: true },
        },
      },
      ImportDashboardRequest: {
        type: "object",
        required: ["payload"],
        properties: {
          payload: {
            description:
              "The file to import. A NeoDash dashboard is recognised by its pages' `reports` arrays; anything else must be a NeoBoard export.",
            anyOf: [
              { $ref: "#/components/schemas/DashboardImportFile" },
              { $ref: "#/components/schemas/NeoDashDashboard" },
            ],
          },
          connectionMapping: {
            type: "object",
            additionalProperties: { type: "string" },
            default: {},
            description:
              "Connection key, as the file's widgets name it in `connectionId` (`conn_0`, …; `neodash-default` for a NeoDash " +
              "file) → id of a connection the caller can use (their own, any shared in the tenant, or, for an admin, any in the tenant). An empty value leaves the key unmapped: in a NeoBoard file its " +
              "widgets keep the key as their `connectionId`; a NeoDash file's widgets get no connection.",
          },
          skippedConnections: {
            type: "array",
            items: { type: "string" },
            default: [],
            description:
              "Connection keys to import without a connection: their widgets get an empty `connectionId` and a note says so.",
          },
        },
      },
      ImportedDashboard: {
        allOf: [
          { $ref: "#/components/schemas/Dashboard" },
          {
            type: "object",
            required: ["notes", "unassignedWidgetCount"],
            properties: {
              notes: {
                type: "array",
                items: { type: "string" },
                description:
                  "What the import changed or could not carry over, such as converted or dropped NeoDash reports, the " +
                  "parameter-select widgets a NeoDash import creates, and widgets left without a connection (for a NeoDash " +
                  "file only when its connection was skipped). May be empty.",
              },
              unassignedWidgetCount: {
                type: "integer",
                minimum: 0,
                description:
                  "Widgets with an empty `connectionId`, excluding content-only widgets (markdown, iframe). A widget whose " +
                  "key was left neither mapped nor skipped is not counted.",
              },
            },
          },
        ],
      },
      DashboardShare: {
        type: "object",
        required: [
          "id",
          "role",
          "createdAt",
          "userName",
          "userEmail",
          "userRole",
        ],
        properties: {
          id: {
            type: "string",
            description: "The share's id; DELETE takes it as `shareId`.",
          },
          role: { type: "string", enum: ["viewer", "editor"] },
          createdAt: { type: "string", format: "date-time", nullable: true },
          userName: { type: "string", nullable: true },
          userEmail: { type: "string", format: "email" },
          userRole: {
            type: "string",
            enum: ["admin", "creator", "reader"],
            description:
              "The sharee's global role. An editor share gives a reader no more than viewer (#1056).",
          },
        },
      },
      ShareDashboardRequest: {
        type: "object",
        required: ["email", "role"],
        properties: {
          email: {
            type: "string",
            format: "email",
            description:
              "Any user in the caller's tenant, disabled ones included, other than the caller; matched ignoring case and surrounding spaces (#2001).",
          },
          role: { type: "string", enum: ["viewer", "editor"] },
        },
      },
      QueryRequest: {
        type: "object",
        required: ["connectionId"],
        oneOf: [{ required: ["query"] }, { required: ["ref"] }],
        properties: {
          connectionId: { type: "string" },
          query: {
            type: "string",
            description: "Query text. Refused from a reader with a 403.",
            example: "MATCH (n:Movie) RETURN n.title LIMIT 10",
          },
          ref: {
            type: "object",
            required: ["dashboardId", "widgetId"],
            description:
              "A saved query, named instead of sent; exclusive with `query`. Without `seed`, the widget's own query.",
            properties: {
              dashboardId: { type: "string" },
              widgetId: { type: "string" },
              seed: {
                type: "object",
                description:
                  "Names a seed query: empty for a parameter selector's, or with `fieldId` for that form field's.",
                properties: { fieldId: { type: "string" } },
              },
            },
          },
          params: {
            type: "object",
            additionalProperties: true,
            description: "Named query parameters",
          },
          database: {
            type: "string",
            description:
              "The database to run on, for this card. Applied only when the connection allows a per-card database. " +
              "A view-level caller must send the database saved on the widget that runs this query (none, if it saves none), whatever that setting, or the answer is 403.",
          },
          tenantId: {
            type: "string",
            description:
              "Optional check: a non-empty `tenantId` must equal the session's tenant, or the answer is 403.",
          },
          rowLimit: {
            type: "integer",
            minimum: 1,
            description:
              "Return at most this many rows for this run. It can only lower the connection's row cap: a larger value runs at the cap. The query text is never changed; the driver reads one row past the limit to tell, and `meta.truncated` is present, and true, when there were more.",
          },
        },
      },
      WriteQueryRequest: {
        type: "object",
        required: ["connectionId"],
        properties: {
          connectionId: { type: "string" },
          query: {
            type: "string",
            description:
              "Required for a write that is not a form submit (400 without it). A form submit sends either this, equal to the saved text, or `queryHash`.",
          },
          queryHash: {
            type: "string",
            description:
              "A form submit's alternative to `query`: the SHA-256 hex (64 characters) of the query text the page shows. The route compares it with the hash of the saved text and answers 404 on a mismatch, a stale page.",
          },
          params: {
            type: "object",
            additionalProperties: true,
            description:
              "Named query parameters. On a form submit, only the form's own fields are bound.",
          },
          widgetId: {
            type: "string",
            description:
              "The stored widget this write comes from, sent with `dashboardId`; the two count only together, and one alone is a plain write. " +
              "With both, the widget must be on a dashboard the caller can open and on this connection, or the answer is 404. " +
              "A form runs its saved query (the `query` or `queryHash` sent must match it) for anyone who can open the dashboard. " +
              "Any other widget needs write permission, the caller's own connection and write mode on the widget, or the answer is 403. " +
              "Either way it runs on the widget's saved database when the connection allows a per-card one.",
          },
          dashboardId: {
            type: "string",
            description: "The dashboard that holds `widgetId`.",
          },
        },
      },
      QueryResponse: {
        type: "object",
        required: ["data", "error", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["data"],
            properties: {
              data: {
                description:
                  "The result rows. A built-in connector returns an array of row objects (column name to value), empty when nothing matched; another connector's result passes through as it returns it.",
                oneOf: [
                  { type: "array", items: { type: "object" } },
                  { type: "object" },
                ],
              },
            },
          },
          error: {
            type: "object",
            nullable: true,
            description: "Always null on success.",
          },
          meta: {
            type: "object",
            required: [
              "resultId",
              "connectorType",
              "serverDurationMs",
              "rowLimit",
            ],
            properties: {
              resultId: {
                type: "string",
                description:
                  "16 hex characters hashing the connection, the database the run used, the query text (trimmed, otherwise exactly as written), the params and `rowLimit`.",
              },
              connectorType: {
                type: "string",
                description:
                  "The type of the connector that ran the query, as `GET /api/connectors` lists it. The graph chart reads that connector's `graphExpansion` from it.",
              },
              schedulerWaitMs: {
                type: "integer",
                description:
                  "Part of serverDurationMs spent waiting for a slot in the connection queue; absent when no scheduler ran.",
              },
              serverDurationMs: {
                type: "integer",
                description:
                  "Wall time of the whole run on the server, queue wait included; not database execution time.",
              },
              rowLimit: {
                type: "integer",
                description: `The row cap this run applied: the request's \`rowLimit\` if lower, else the connection's \`maxRows\`, else ${DEFAULT_MAX_ROWS}`,
              },
              truncated: {
                type: "boolean",
                description:
                  "Present, and true, only when the result had more rows than `rowLimit`",
              },
            },
          },
        },
      },
      WriteQueryResponse: {
        type: "object",
        required: ["data", "error", "meta"],
        properties: {
          data: {
            description:
              "The rows the write returned, capped at the connection's `maxRows`. A built-in connector returns an array of row objects; another connector's result passes through as it returns it.",
            oneOf: [
              { type: "array", items: { type: "object" } },
              { type: "object" },
            ],
          },
          error: {
            type: "object",
            nullable: true,
            description: "Always null on success.",
          },
          meta: {
            type: "object",
            required: ["serverDurationMs", "rowLimit"],
            properties: {
              schedulerWaitMs: {
                type: "integer",
                description:
                  "Part of serverDurationMs spent waiting for a slot in the connection queue; absent when no scheduler ran.",
              },
              serverDurationMs: {
                type: "integer",
                description:
                  "Wall time of the whole run on the server; not database execution time.",
              },
              rowLimit: {
                type: "integer",
                description: `The cap applied to the rows the write returned: the connection's \`maxRows\`, else ${DEFAULT_MAX_ROWS}`,
              },
              truncated: {
                type: "boolean",
                description:
                  "Present, and true, only when the write returned more rows than `rowLimit`",
              },
            },
          },
        },
      },
      User: {
        type: "object",
        description:
          "A user as GET /api/users, GET /api/users/{id} and PATCH /api/users/{id} answer with it.",
        required: [
          "id",
          "name",
          "email",
          "role",
          "canWrite",
          "canManageTools",
          "disabledAt",
          "lastLoginAt",
          "createdAt",
        ],
        properties: {
          canManageTools: {
            type: "boolean",
            description:
              "The stored option: an admin allowed this user to manage MCP tools. Admins always do and readers never, whatever it holds.",
          },
          id: { type: "string" },
          name: {
            type: "string",
            nullable: true,
            description:
              "Can be null for a user provisioned through single sign-on without a name.",
          },
          email: { type: "string", format: "email" },
          role: { type: "string", enum: ["admin", "creator", "reader"] },
          canWrite: {
            type: "boolean",
            description:
              "The stored write flag. It only matters for creators: admins always write and readers never do, whatever it holds.",
          },
          disabledAt: {
            type: "string",
            format: "date-time",
            nullable: true,
            description:
              "When the user was disabled; null while enabled. A disabled user cannot sign in or use their API keys.",
          },
          lastLoginAt: {
            type: "string",
            format: "date-time",
            nullable: true,
            description:
              "Last sign-in, recorded best effort; null until the first one. A user created through single sign-on gets it only from their second sign-in.",
          },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      CreatedUser: {
        type: "object",
        description: "The user POST /api/users answers with.",
        required: ["id", "name", "email", "role", "canWrite", "createdAt"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          email: { type: "string", format: "email" },
          role: { type: "string", enum: ["admin", "creator", "reader"] },
          canWrite: {
            type: "boolean",
            description:
              "The stored write flag. It only matters for creators: admins always write and readers never do, whatever it holds.",
          },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      CreateUserRequest: {
        type: "object",
        required: ["name", "email", "password"],
        properties: {
          name: { type: "string", minLength: 1 },
          email: { type: "string", format: "email" },
          password: NEW_PASSWORD,
          role: {
            type: "string",
            enum: ["admin", "creator", "reader"],
            default: "creator",
          },
          canWrite: { type: "boolean", default: true },
          forcePasswordChange: {
            type: "boolean",
            default: false,
            description:
              "Make the user change their password at first sign-in; until then their session can make no changing API call except the password change (PUT /api/users/me/password) and the /api/auth sign-in and sign-out endpoints.",
          },
        },
      },
      UpdateUserRequest: {
        type: "object",
        description:
          "At least one of `role`, `canWrite`, `canManageTools` and `disabled` is required (400 otherwise); other keys, `name` included, are ignored.",
        properties: {
          role: { type: "string", enum: ["admin", "creator", "reader"] },
          canWrite: { type: "boolean" },
          canManageTools: {
            type: "boolean",
            description:
              "Allow a creator to publish saved queries as MCP tools. Refused (400) for a reader; set to false when a user becomes one.",
          },
          disabled: {
            type: "boolean",
            description:
              "true sets `disabledAt` (the user can no longer sign in or use their API keys); false clears it.",
          },
        },
      },
      UserProfile: {
        type: "object",
        description: "The caller's own user, as GET /api/users/me answers it.",
        required: [
          "id",
          "name",
          "email",
          "role",
          "canWrite",
          "canManageTools",
          "createdAt",
        ],
        properties: {
          canManageTools: {
            type: "boolean",
            description:
              "Whether the caller manages MCP tools, as the tool routes decide it: admins always, readers never, a creator when an admin allowed it and they can write.",
          },
          id: { type: "string" },
          name: {
            type: "string",
            nullable: true,
            description:
              "Can be null for a user provisioned through single sign-on without a name.",
          },
          email: { type: "string", format: "email" },
          role: { type: "string", enum: ["admin", "creator", "reader"] },
          canWrite: {
            type: "boolean",
            description:
              "The stored write flag. It only matters for creators: admins always write and readers never do, whatever it holds.",
          },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      McpToolParam: {
        type: "object",
        required: ["type"],
        properties: {
          type: { type: "string", enum: ["text", "number", "boolean"] },
          description: { type: "string", maxLength: 200 },
        },
      },
      McpTool: {
        type: "object",
        description: "A tool as the Tools tab lists it. Never the query text.",
        required: ["id", "slug", "name", "description", "enabled", "params"],
        properties: {
          id: { type: "string" },
          slug: { type: "string", pattern: "^[a-z][a-z0-9_]{0,47}$" },
          name: { type: "string", description: "`saved_<slug>`." },
          description: { type: "string", maxLength: 300 },
          enabled: { type: "boolean" },
          templateId: { type: "string" },
          templateName: { type: "string" },
          connectionId: { type: "string" },
          connectionName: { type: "string" },
          connectionType: { type: "string" },
          database: { type: "string", nullable: true },
          params: {
            type: "object",
            additionalProperties: {
              $ref: "#/components/schemas/McpToolParam",
            },
          },
          paramNames: {
            type: "array",
            items: { type: "string" },
            description: "The query's `$param_` names, in order.",
          },
          createdByName: { type: "string", nullable: true },
          createdAt: {
            type: "string",
            format: "date-time",
            nullable: true,
          },
        },
      },
      McpToolRecord: {
        type: "object",
        description: "The stored tool, as POST and PATCH answer it.",
        required: ["id", "slug", "description", "enabled"],
        properties: {
          id: { type: "string" },
          slug: { type: "string" },
          description: { type: "string" },
          enabled: { type: "boolean" },
          templateId: { type: "string" },
          connectionId: { type: "string" },
          database: { type: "string", nullable: true },
          params: {
            type: "object",
            additionalProperties: {
              $ref: "#/components/schemas/McpToolParam",
            },
          },
        },
      },
      CreateMcpToolRequest: {
        type: "object",
        required: ["templateId", "connectionId", "slug", "description"],
        properties: {
          templateId: { type: "string" },
          connectionId: { type: "string" },
          database: { type: "string", nullable: true },
          slug: {
            type: "string",
            description:
              "Lower-case letters, digits and underscores, starting with a letter, up to 48; unique in the workspace.",
          },
          description: { type: "string", minLength: 1, maxLength: 300 },
          params: {
            type: "object",
            description:
              "Type and description for each `$param_` name of the query; a name left out is a text parameter. `limit` cannot be a parameter name.",
            additionalProperties: {
              $ref: "#/components/schemas/McpToolParam",
            },
          },
        },
      },
      UpdateMcpToolRequest: {
        type: "object",
        properties: {
          description: { type: "string", minLength: 1, maxLength: 300 },
          connectionId: { type: "string" },
          database: { type: "string", nullable: true },
          enabled: { type: "boolean" },
          params: {
            type: "object",
            additionalProperties: {
              $ref: "#/components/schemas/McpToolParam",
            },
          },
        },
      },
      UpdateProfileRequest: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", minLength: 1 } },
      },
      ModelProviderRequest: {
        type: "object",
        required: ["kind", "model"],
        properties: {
          kind: { type: "string", enum: ["anthropic", "openai-compatible"] },
          baseUrl: {
            type: "string",
            description:
              "Required for `openai-compatible` (http or https, ending in /v1); ignored for `anthropic`.",
          },
          apiKey: {
            type: "string",
            description:
              "Write-only. Blank keeps the stored key when `kind` and the `baseUrl` origin are unchanged.",
          },
          model: {
            type: "string",
            description: "The model id, typed by the admin.",
          },
          allowSummaries: {
            type: "boolean",
            description:
              "Allow `/api/ai/summary` to send rows of results (#2852). Off on a new provider. Left out, the saved value stays. A change of `kind` or of any part of `baseUrl` turns it off, whatever is sent.",
          },
          models: {
            type: "array",
            maxItems: 100,
            description:
              "The models ticked for the chat, the default first. Left out, the saved ones stay. A changed `kind` or `baseUrl` clears them, sent or not.",
            items: { $ref: "#/components/schemas/AiModel" },
          },
        },
      },
      ModelProvider: {
        type: "object",
        required: ["configured"],
        properties: {
          configured: { type: "boolean" },
          kind: { type: "string", enum: ["anthropic", "openai-compatible"] },
          baseUrl: { type: "string", nullable: true },
          model: { type: "string" },
          models: {
            type: "array",
            items: { $ref: "#/components/schemas/AiModel" },
          },
          allowSummaries: { type: "boolean" },
          hasKey: { type: "boolean" },
          keyReadable: { type: "boolean" },
          updatedByName: { type: "string", nullable: true },
          updatedAt: { type: "string", format: "date-time", nullable: true },
        },
      },
      ModelProviderTestResult: {
        type: "object",
        required: ["success", "code", "message"],
        properties: {
          success: { type: "boolean" },
          code: {
            type: "string",
            enum: [
              "ok",
              "auth",
              "model",
              "unreachable",
              "timeout",
              "key_unreadable",
              "other",
            ],
          },
          status: {
            type: "integer",
            description: "The provider's HTTP status, when it answered.",
          },
          message: { type: "string" },
        },
      },
      GenerateQueryAvailable: {
        type: "object",
        required: ["available"],
        properties: {
          available: { type: "boolean" },
          summaries: { type: "boolean" },
          models: {
            type: "array",
            description:
              "The models the chat offers, the default first. Empty: the model typed in Settings.",
            items: { $ref: "#/components/schemas/AiModel" },
          },
        },
      },
      AiModel: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" }, name: { type: "string" } },
      },
      ModelProviderModels: {
        type: "object",
        required: ["models", "cut"],
        properties: {
          models: {
            type: "array",
            items: { $ref: "#/components/schemas/AiModel" },
          },
          cut: {
            type: "boolean",
            description: "The endpoint lists more than 1,000 models.",
          },
        },
      },
      GenerateQueryRequest: {
        type: "object",
        required: ["connectionId", "chartType", "sentence"],
        properties: {
          connectionId: { type: "string" },
          chartType: {
            type: "string",
            description: "Any chart type but `form`.",
          },
          sentence: { type: "string", minLength: 1, maxLength: 500 },
          database: {
            type: "string",
            description:
              "The widget's own database. Optional; empty or absent is the connection's default. Any other value is refused with `database_override` (#2665).",
          },
        },
      },
      SummaryRequest: {
        type: "object",
        required: ["connectionId", "chartType", "sentence", "query"],
        properties: {
          connectionId: { type: "string" },
          chartType: { type: "string" },
          model: {
            type: "string",
            description: "The id of one of the ticked models.",
          },
          sentence: {
            type: "string",
            minLength: 1,
            maxLength: 500,
            description: "The question the query answers.",
          },
          query: { type: "string", minLength: 1, maxLength: 8000 },
          params: {
            type: "object",
            additionalProperties: true,
            description:
              "The query's parameter values, bound by the run. Never sent to the AI.",
          },
        },
      },
      SummaryAnswer: {
        type: "object",
        required: ["summary", "sent", "cut", "cellsCut"],
        properties: {
          summary: { type: "string" },
          sent: { type: "integer", description: "Rows sent." },
          cut: {
            type: "boolean",
            description: "The result has more rows than were sent.",
          },
          cellsCut: {
            type: "boolean",
            description: "A value over 200 characters was cut.",
          },
        },
      },
      ChatRequest: {
        type: "object",
        required: ["connectionId", "chartType", "picked", "sentence"],
        properties: {
          connectionId: { type: "string" },
          chartType: {
            type: "string",
            description: "The widget's type now.",
          },
          model: {
            type: "string",
            description: "The id of one of the ticked models.",
          },
          picked: {
            type: "boolean",
            description:
              "The person picked `chartType`; otherwise a first question lets the AI choose.",
          },
          sentence: { type: "string", minLength: 1, maxLength: 500 },
          query: {
            type: "string",
            maxLength: 8000,
            description:
              "The query in the editor. Not empty: the sentence asks to change it.",
          },
          filters: {
            type: "array",
            maxItems: 100,
            items: { type: "string", pattern: String.raw`^\w+$` },
            description: "The dashboard's filter names, never their values.",
          },
          database: {
            type: "string",
            description:
              "Optional; empty or absent is the connection's default. Any other value is refused with `database_override`.",
          },
        },
      },
      ChatAnswer: {
        oneOf: [
          {
            type: "object",
            required: ["chart", "query", "says", "terms"],
            properties: {
              chart: { type: "string" },
              query: { type: "string" },
              says: { type: "string" },
              terms: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    kind: { type: "string" },
                    key: { type: "string" },
                  },
                },
              },
            },
          },
          {
            type: "object",
            required: ["cannot"],
            properties: { cannot: { type: "string" } },
          },
        ],
      },
      FilledPicks: {
        oneOf: [
          {
            type: "object",
            required: ["picks", "unsaidRows"],
            properties: {
              picks: {
                type: "object",
                description:
                  "The picks `/api/query-builder` takes: `path`, `shape` and what the shape needs.",
              },
              unsaidRows: { type: "boolean" },
            },
          },
          {
            type: "object",
            required: ["misfit"],
            properties: {
              misfit: {
                type: "object",
                required: ["part", "reason"],
                properties: {
                  part: {
                    type: "string",
                    nullable: true,
                    description: "Words of the sentence, as it has them.",
                  },
                  reason: {
                    type: "string",
                    enum: [
                      "not_in_model",
                      "either_or",
                      "absent",
                      "partial_text",
                      "relative_date",
                      "computed",
                      "measure_condition",
                      "relationship_itself",
                      "too_long",
                      "other",
                    ],
                  },
                },
              },
            },
          },
        ],
      },
      GeneratedQuery: {
        type: "object",
        required: ["query", "terms"],
        properties: {
          query: { type: "string" },
          terms: {
            type: "array",
            description:
              "The model's names found as whole names in the query, worked out by the server.",
            items: {
              type: "object",
              required: ["kind", "key"],
              properties: {
                kind: { type: "string" },
                key: { type: "string" },
              },
            },
          },
        },
      },
      QueryBuilderRequest: {
        type: "object",
        required: ["action", "connectionId"],
        properties: {
          action: { type: "string", enum: ["options", "build"] },
          connectionId: { type: "string" },
          path: {
            type: "object",
            description:
              "`options` only: `{ start, steps: [{ relationship, direction: out|in, entity }] }`, at most 3 steps. Omit it to list the entities to start from.",
          },
          picks: {
            type: "object",
            description:
              "`build` only: `{ shape: measureByGroup|measure|fields|path, path, group?, measure?, fields?, filters?, sort?, rows? }`. A pick names a step of the path (0 is the start entity).",
          },
        },
      },
      QueryBuilderAnswer: {
        type: "object",
        description:
          "`build`: `{ query }`. `options`: `{ steps, entities, follow, path }`, where `steps` is what the connector can build and `path` lists, per step, `{ entity, count, fields: [{ field, group, filter, measures }] }`.",
        properties: {
          query: { type: "string" },
          steps: { type: "object" },
          entities: { type: "array", items: { type: "object" } },
          follow: { type: "array", items: { type: "object" } },
          path: { type: "array", items: { type: "object" } },
        },
      },
      UpdateSettingsRequest: {
        type: "object",
        required: ["changes"],
        properties: {
          changes: {
            type: "object",
            description:
              "QUERY_MAX_CONCURRENT, QUERY_MAX_PER_USER, QUERY_MAX_QUEUE_DEPTH, QUERY_QUEUE_TIMEOUT_MS (ms), QUERY_SHED_THRESHOLD (0.1-1), REGISTRATION_ENABLED, LOG_LEVEL. `null` resets a key.",
            additionalProperties: true,
          },
        },
      },
      SystemSettings: {
        type: "object",
        properties: {
          settings: {
            type: "object",
            description:
              "Per key: `value`, `source` (locked, database, env, default), `base` ({ value, source }), `updatedByName`, `updatedAt`.",
            additionalProperties: true,
          },
          sessionMaxAge: {
            type: "object",
            properties: {
              seconds: { type: "integer" },
              source: { type: "string", enum: ["env", "default"] },
            },
          },
        },
      },
      ChangePasswordRequest: {
        type: "object",
        required: ["currentPassword", "newPassword"],
        properties: {
          currentPassword: { type: "string", minLength: 1, format: "password" },
          newPassword: NEW_PASSWORD,
        },
      },
      ResetPasswordRequest: {
        type: "object",
        description:
          "Exactly one of `newPassword` or `generatePassword: true` (400 otherwise).",
        properties: {
          newPassword: NEW_PASSWORD,
          generatePassword: { type: "boolean", default: false },
          forcePasswordChange: {
            type: "boolean",
            default: false,
            description:
              "true makes the user change the password at their next sign-in; false leaves the flag as it was.",
          },
        },
      },
      ResetPasswordResult: {
        type: "object",
        required: ["reset"],
        properties: {
          reset: { type: "boolean", enum: [true] },
          generatedPassword: {
            type: "string",
            description:
              "Present only when the request set `generatePassword`. Shown this once.",
          },
        },
      },
      WidgetTemplate: {
        type: "object",
        required: [
          "id",
          "name",
          "description",
          "tags",
          "chartType",
          "connectorType",
          "connectionId",
          "query",
          "params",
          "settings",
          "previewImageUrl",
          "createdBy",
          "tenantId",
          "createdAt",
          "updatedAt",
        ],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          description: { type: "string", nullable: true },
          tags: {
            type: "array",
            items: { type: "string" },
            nullable: true,
            description: "[] when omitted at creation; the column allows null.",
          },
          chartType: { type: "string" },
          connectorType: {
            type: "string",
            nullable: true,
            description:
              "A registered connector type (GET /api/connectors lists the installed ones), or null for a widget that needs no connection; such a template is offered on every connection.",
          },
          connectionId: { type: "string", nullable: true },
          query: { type: "string" },
          params: {
            type: "object",
            nullable: true,
            additionalProperties: true,
          },
          settings: {
            type: "object",
            nullable: true,
            additionalProperties: true,
            description:
              "Never holds `connectionId`: the server drops it in favour of the top-level `connectionId`.",
          },
          previewImageUrl: {
            type: "string",
            nullable: true,
            description: "A data:image/ URI.",
          },
          createdBy: { type: "string" },
          tenantId: { type: "string" },
          createdAt: { type: "string", format: "date-time", nullable: true },
          updatedAt: { type: "string", format: "date-time", nullable: true },
        },
      },
      CreateWidgetTemplateRequest: {
        type: "object",
        // connectorType is absent for a widget that needs no connection
        // (markdown, iframe) — #1900.
        required: ["name", "chartType"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 255 },
          description: { type: "string", maxLength: 1000 },
          tags: {
            ...TAGS_SCHEMA,
          },
          chartType: { type: "string", minLength: 1 },
          connectorType: {
            type: "string",
            description:
              "A registered connector type; GET /api/connectors lists the installed ones. Omit it for a widget that needs no connection — such a template is offered on every connection.",
          },
          connectionId: { type: "string" },
          query: { type: "string", default: "" },
          params: { type: "object", additionalProperties: true },
          settings: {
            type: "object",
            additionalProperties: true,
            description:
              "A `connectionId` key here is dropped; set the top-level `connectionId`.",
          },
          previewImageUrl: {
            type: "string",
            pattern: "^data:image/",
            maxLength: 512000,
            description: "A data:image/ URI of at most 500 KB.",
          },
        },
      },
      UpdateWidgetTemplateRequest: {
        type: "object",
        description:
          "Every field is optional; an omitted field keeps its stored value. `updatedAt` is always bumped, so an empty object is accepted. " +
          "Only `connectionId` can be cleared to null; `params` and `settings` replace the stored object whole.",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 255 },
          description: { type: "string", maxLength: 1000 },
          tags: {
            ...TAGS_SCHEMA,
          },
          chartType: { type: "string", minLength: 1 },
          connectorType: {
            type: "string",
            description:
              "A registered connector type; GET /api/connectors lists the installed ones. It cannot be cleared to null.",
          },
          connectionId: {
            type: "string",
            nullable: true,
            description: "null unbinds the template from its connection.",
          },
          query: { type: "string" },
          params: { type: "object", additionalProperties: true },
          settings: {
            type: "object",
            additionalProperties: true,
            description:
              "A `connectionId` key here is dropped; set the top-level `connectionId`.",
          },
          previewImageUrl: {
            type: "string",
            pattern: "^data:image/",
            maxLength: 512000,
            description: "A data:image/ URI of at most 500 KB.",
          },
        },
      },
      ApiKey: {
        type: "object",
        required: [
          "id",
          "name",
          "keyPrefix",
          "lastUsedAt",
          "expiresAt",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          keyPrefix: {
            type: "string",
            nullable: true,
            description:
              "Non-secret display prefix: `nb_` and the key's first 8 hex characters. Null for keys created before #1038.",
            example: "nb_1a2b3c4d",
          },
          createdAt: { type: "string", format: "date-time", nullable: true },
          lastUsedAt: { type: "string", format: "date-time", nullable: true },
          expiresAt: { type: "string", format: "date-time", nullable: true },
        },
      },
      ApiKeyCreated: {
        type: "object",
        description:
          "Returned only once at creation time — includes the plaintext key.",
        required: ["id", "name", "keyPrefix", "expiresAt", "createdAt", "key"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          keyPrefix: {
            type: "string",
            description:
              "`nb_` and the first 8 hex characters of `key`; safe to display.",
            example: "nb_a1b2c3d4",
          },
          createdAt: { type: "string", format: "date-time" },
          expiresAt: { type: "string", format: "date-time", nullable: true },
          key: {
            type: "string",
            description:
              "Plaintext API key (nb_ prefix + 64 hex chars). Shown only once.",
            example: "nb_a1b2c3d4e5f6...",
          },
        },
      },
      CreateApiKeyRequest: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1, example: "CI/CD Pipeline" },
          expiresAt: {
            type: "string",
            format: "date-time",
            description:
              "Optional expiration, in UTC with a `Z` suffix (e.g. 2030-01-01T00:00:00Z); an offset such as +02:00, a bare date or a time already past answers 400. Omit for a non-expiring key.",
          },
        },
      },
    },
  },
} as const;

export type OpenApiSpec = typeof SPEC;
export default SPEC;
