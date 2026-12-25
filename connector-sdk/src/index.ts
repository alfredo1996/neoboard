/**
 * @neoboard/connector-sdk — the stable contract for building NeoBoard connectors.
 *
 * Implement {@link ConnectorPlugin} (with {@link ConnectionModule} +
 * {@link AuthenticationModule}) and honor the query-safety helpers to add a new
 * database or service connector. The built-in Neo4j and PostgreSQL connectors
 * in @neoboard/connection are themselves built on this package.
 */

/// Config + core types
export {
  DEFAULT_CONNECTION_CONFIG,
  DEFAULT_AUTHENTICATION_CONFIG,
  QueryStatus,
  AuthType,
} from "./generalized/interfaces";
export type {
  AccessMode,
  AuthConfig,
  ConnectionConfig,
  QueryParams,
  QueryCallback,
} from "./generalized/interfaces";

/// Base classes a connector extends
export { ConnectionModule } from "./generalized/ConnectionModule";
export { AuthenticationModule } from "./generalized/AuthenticationModule";

/// Errors + their classification (#1903)
export {
  ConnectorError,
  ConnectorErrorType,
  defaultClassifyError,
  wrapError,
} from "./generalized/ConnectorError";
export type {
  ClassifyError,
  ConnectorConstraintKind,
  ConnectorErrorClassification,
} from "./generalized/ConnectorError";
export {
  createErrorClassifier,
  mergeSignals,
  MALFORMED_URI_SIGNALS,
  UNREACHABLE_HOST_SIGNALS,
  PERMANENT_FAILURE_SIGNALS,
  TRANSIENT_FAILURE_SIGNALS,
} from "./generalized/classify-error";
export type {
  ErrorSignals,
  ErrorClassifierTables,
} from "./generalized/classify-error";

/// Record parser base class
export { NeodashRecordParser } from "./generalized/NeodashRecordParser";

/// Row value contract (#1904): what a result row may hold
export {
  isGraphNode,
  isGraphRelationship,
  isGraphPath,
  integerToRowValue,
  toIsoDuration,
} from "./generalized/row-value";
export type {
  Row,
  RowValue,
  GraphValue,
  GraphNode,
  GraphRelationship,
  GraphPath,
  GraphPathSegment,
  DurationParts,
} from "./generalized/row-value";

/// Query-safety helpers
export {
  collectUpToLimit,
  drainRetainingUpTo,
} from "./generalized/stream-rows";
export type { CollectedRows } from "./generalized/stream-rows";
export { errorHasMessage, determineQueryStatus } from "./generalized/utils";
export { resolveQueryTimeout } from "./generalized/resolve-query-timeout";

/// Schema types + the schema-manager contract (#1119)
export type {
  DatabaseSchema,
  TableDef,
  ColumnDef,
  PropertyDef,
  RelationshipPattern,
  ForeignKeyDef,
  SchemaManager,
} from "./schema/types";
export { toTerms } from "./schema/terms";
export type { SchemaTerm, TermKind, TermJoin } from "./schema/terms";

/// Connector descriptor (pure data) + config validation
export type {
  ConnectorDescriptor,
  ConnectorField,
  ConnectorConfig,
  ConfigValidation,
} from "./generalized/descriptor";
export {
  toDescriptor,
  validateConfig,
  MAX_ICON_SVG_BYTES,
} from "./generalized/descriptor";
export { validateUri } from "./generalized/validate-uri";
export { connectionAddress } from "./generalized/connection-address";

/// Optional builders for the fields most connectors share
export {
  uriField,
  usernameField,
  passwordField,
  databaseField,
  timeoutField,
  poolSizeField,
} from "./generalized/fields";

/// Connector plugin contract + registry factory
export type {
  ConnectorPlugin,
  ConnectorRegistry,
} from "./generalized/connector-plugin";
export { createConnectorRegistry } from "./generalized/connector-plugin";

/// Query builder (#1696): picks as data, and the optional builder contract
export {
  parsePicks,
  parsePath,
  checkPicks,
  checkPath,
  followOptions,
  FILTER_OPERATORS,
  fieldsClauses,
  limitClause,
  orderClause,
  QueryBuilderRefusal,
  stepAlias,
  parameterToken,
  freshName,
  outputNames,
  dayRange,
  typedValueProblem,
  MAX_VALUE_CHARS,
  PARAMETER_NAME,
  MAX_RELATIONSHIPS,
  MAX_FILTERS,
  DEFAULT_PATH_ROWS,
  MAX_PICK_ROWS,
  MEASURE_FNS,
  FILTER_OPS,
} from "./query-builder";
export type {
  BuilderPicks,
  BuilderPath,
  BuilderFilter,
  FilterTarget,
  BuilderSort,
  BuilderSteps,
  CheckContext,
  FieldOptions,
  FieldRef,
  FilterOp,
  Measure,
  MeasureFn,
  OutputNames,
  PathStep,
  QueryBuilder,
  StepOptions,
  ValueType,
} from "./query-builder";

/// Connector type constants

/// Query-safety conformance harness (#1122)
export { buildConformanceCases } from "./conformance/query-safety";
export type {
  ConformanceSetup,
  ConformanceQueries,
  ConformanceCase,
} from "./conformance/query-safety";

/// Result-shape conformance harness (#1904) — pure, no database
export { buildShapeConformanceCases } from "./conformance/result-shapes";
export type {
  ShapeFixture,
  ShapeFixtures,
  ShapeConformanceOptions,
  ShapeConformanceCase,
} from "./conformance/result-shapes";
