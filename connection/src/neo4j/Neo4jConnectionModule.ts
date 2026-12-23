import {
  collectUpToLimit,
  ConnectionConfig,
  ConnectionModule,
  ConnectorConfig,
  ConnectorError,
  ConnectorErrorType,
  DEFAULT_CONNECTION_CONFIG,
  determineQueryStatus,
  drainRetainingUpTo,
  QueryCallback,
  QueryParams,
  QueryStatus,
  resolveQueryTimeout,
  wrapError,
} from "@neoboard/connector-sdk";
import neo4j, { ManagedTransaction, Session, Transaction } from "neo4j-driver";
import { Neo4jAuthenticationModule } from "./Neo4jAuthenticationModule";
import { Driver, type TransactionConfig } from "neo4j-driver-core";
import { Neo4jRecordParser } from "./Neo4jRecordParser";
import { toNeo4jParams } from "./coerce-params";
import { optionalString } from "../config-bag";
import { classifyNeo4jError } from "./classify-error";

/**
 * Transaction config for the hardcoded introspection and health-check queries,
 * which ran with no timeout at all (#1302).
 *
 * ponytail: `timeout` is enforced by the server. The driver has no client-side
 * query bound, so a server that accepts the connection and then stops
 * answering still hangs the await; bound it at the caller if that shows up.
 */
const INTROSPECTION_TX_CONFIG = { timeout: DEFAULT_CONNECTION_CONFIG.timeout };

const ABORTED = () =>
  new ConnectorError("The query was aborted", ConnectorErrorType.QUERY);

/**
 * One write, sent once (#2803). The driver's executeWrite sends the statement
 * again after a dropped connection even with `maxTransactionRetryTime: 0` (its
 * check is `elapsed > max`, and no time has passed at the first failure), so a
 * drop at COMMIT saved a row twice. An explicit transaction is never re-run.
 */
async function writeOnce<R>(
  session: Session,
  work: (tx: Transaction) => Promise<R>,
  txConfig: TransactionConfig,
): Promise<R> {
  const tx = await session.beginTransaction(txConfig);
  try {
    const result = await work(tx);
    await tx.commit();
    return result;
  } catch (error) {
    // A failed commit leaves nothing open. A rollback's own failure must not
    // hide why the write failed.
    if (tx.isOpen()) await tx.rollback().catch(() => {});
    throw error;
  }
}

/**
 * Neo4jConnectionModule
 * Handles connection, query execution, and transaction management for a Neo4j database.
 */
export class Neo4jConnectionModule extends ConnectionModule {
  authModule: Neo4jAuthenticationModule;
  private readonly parser: Neo4jRecordParser;
  /** The bag's `database` — used when a call does not name one itself. */
  private readonly database: string | undefined;
  /**
   * The bag's `queryTimeout` — the one timeout field this connector declares,
   * and so the only one it reads (#1898).
   */
  private readonly queryTimeout: unknown;

  /**
   * Creates a new Neo4jConnectionModule instance.
   * @param config - The connection's config bag (see `descriptor.ts`).
   */
  constructor(config: ConnectorConfig) {
    super();
    this.authModule = new Neo4jAuthenticationModule(config);
    this.parser = new Neo4jRecordParser();
    this.database = optionalString(config.database);
    this.queryTimeout = config.queryTimeout;
  }

  getDriver(): Driver {
    return this.authModule.getDriver();
  }

  /**
   * Close the underlying driver and release all pooled connections.
   */
  async close(): Promise<void> {
    await this.authModule.close();
  }

  /**
   * Executes a Cypher query in a transaction: a read in a managed one, a write
   * in an explicit one that is never re-run (see `writeOnce`).
   * Supports success and failure callbacks.
   *
   * @param queryParams - An object containing the Cypher query and parameters.
   * @param callbacks - Object containing onSuccess and onFail callbacks.
   * @param config - Object that contains accessMode
   * @returns A promise resolving to the parsed result of the query.
   */
  async runQuery<T>(
    queryParams: QueryParams, // Now we accept the whole object as parameter
    callbacks: QueryCallback<T>, // Accept the callbacks as an object
    config: ConnectionConfig,
  ) {
    const { query, params = {} } = queryParams;
    if (this.handleEmptyQuery(query, callbacks)) return;
    const payload = await this._runCypherQuery<T>(
      query,
      callbacks,
      config,
      params,
    );
    // Delivered here, outside _runCypherQuery's try, so a throwing consumer
    // handler is not caught as a query failure — no ERROR status, no onFail.
    // It rejects runQuery instead, which is the caller's own error to handle
    // (#1642).
    if (payload !== undefined) callbacks.onSuccess?.(payload);
  }

  /**
   * Executes a Cypher query inside a transaction.
   *
   * @param query - The Cypher query to execute.
   * @param params - The parameters to pass to the query.
   * @param config - Connection configuration object.
   * @param callbacks - Object containing onSuccess, onFail and setStatus callbacks.
   * @returns A promise resolving to the query result.
   */
  private async _runCypherQuery<T>(
    query: string,
    callbacks: QueryCallback<T>,
    config: ConnectionConfig,
    params: Record<string, unknown> = {},
  ) {
    // Integral numbers must reach Cypher as Integers, not Floats, or
    // `LIMIT $param` / `SKIP $param` are rejected outright (#1518). Done once
    // here rather than at each tx.run below, so the read and write paths
    // cannot drift.
    const boundParams = toNeo4jParams(params);

    const session = this.getDriver().session({
      defaultAccessMode: neo4j.session[config.accessMode],
      database: config.database ?? this.database,
    });
    const isWrite = config.accessMode === "WRITE";
    // Reads only (#2444): closing the session closes its open transaction, and
    // the server terminates the query. The read then rejects and settles.
    const signal = isWrite ? undefined : config.signal;
    const closeOnAbort = () => {
      void session.close().catch(() => {});
    };
    signal?.addEventListener("abort", closeOnAbort, { once: true });
    try {
      if (signal?.aborted) throw ABORTED();
      const work = async (tx: ManagedTransaction | Transaction) => {
        if (isWrite) {
          // Writes must run to completion so every side effect executes — but
          // that argues for DRAINING the stream, not for retaining it. The
          // old code awaited tx.run(), which buffers every record into
          // QueryResult.records before the slice, so one Form submit against
          // a large table could exhaust the heap shared by every tenant on
          // the process (#1298). Draining pulls each record — all side
          // effects run — while keeping only rowLimit of them.
          return drainRetainingUpTo(
            tx.run(query, boundParams),
            config.rowLimit,
          );
        }
        // Reads stream lazily: do NOT await tx.run(...) (awaiting buffers the
        // whole result set). The Result is async-iterable, so stop after
        // rowLimit + 1 records (the MAX_ROWS+1 truncation probe) — peak memory
        // stays bounded regardless of how many rows match.
        const res = tx.run(query, boundParams);
        return collectUpToLimit(res, config.rowLimit);
      };
      const txConfig: TransactionConfig = {
        // Sets dbms.transaction.timeout for this transaction: an explicit
        // per-query config.timeout, else this connection's own queryTimeout,
        // else the documented default. A falsy value would mean the server
        // default (unlimited on Neo4j 5) or no timeout at all, so it never
        // reaches the driver (#1302, #1898).
        timeout: resolveQueryTimeout(config.timeout, this.queryTimeout),
        // Note: this covers the entire transaction lifecycle, not just query execution.
        // Very long-running queries within the timeout window will still complete.
      };
      const { rows: records, truncated } = isWrite
        ? await writeOnce(session, work, txConfig)
        : await session.executeRead(work, txConfig);
      // Streamed count is capped at rowLimit + 1, which yields the same status
      // as the true count would (> rowLimit ⇒ truncated).
      const rowCount = truncated ? config.rowLimit + 1 : records.length;
      callbacks.setStatus?.(determineQueryStatus(rowCount, config.rowLimit));
      // The ONE pass over the rows (#1904). This used to be three: a walk of
      // every retained record to build a schema for `setSchema`, the parse, and
      // a second parse of records[0] for `setFields` — and the only consumer of
      // either callback was an empty stub in the app, so up to 100 000 rows
      // were walked per query for a result that was thrown away.
      //
      // The driver's Record generics don't unify with the parser's
      // Record<string, unknown>[] input even though the runtime shape is
      // exactly that — bridge the identities once at the result boundary.
      return this.parser.bulkParse(
        records as unknown as Record<string, unknown>[],
      ) as T;
    } catch (err: unknown) {
      const wrapped = signal?.aborted
        ? ABORTED()
        : wrapError(err, classifyNeo4jError);
      callbacks.setStatus?.(
        wrapped.type === ConnectorErrorType.TIMEOUT
          ? QueryStatus.TIMED_OUT
          : QueryStatus.ERROR,
      );
      callbacks.onFail?.(wrapped);
      return undefined;
    } finally {
      signal?.removeEventListener("abort", closeOnAbort);
      await session.close();
    }
  }

  /**
   * Lists available databases on the Neo4j server.
   * Uses SHOW DATABASES (Neo4j 4.x+). Filters out the "system" database
   * and any databases that are not online.
   * Returns an empty array if SHOW DATABASES is not supported (Neo4j < 4.x)
   * or if the query fails for any reason (graceful fallback).
   */
  async listDatabases(): Promise<string[]> {
    const driver = this.getDriver();
    const session = driver.session({
      defaultAccessMode: neo4j.session.READ,
      database: "system",
    });
    try {
      const result = await session.run(
        "SHOW DATABASES YIELD name, currentStatus WHERE name <> 'system' AND currentStatus = 'online' RETURN name",
        {},
        INTROSPECTION_TX_CONFIG,
      );
      return result.records.map((r) => r.get("name") as string);
    } catch {
      // Graceful fallback: SHOW DATABASES not supported or permission denied
      return [];
    } finally {
      await session.close();
    }
  }

  /**
   * Checks if the database connection is working by running a simple query.
   * @returns Promise<boolean> - true if connection is valid, otherwise throws.
   * @param connectionConfig
   */
  async checkConnection(connectionConfig?: ConnectionConfig): Promise<boolean> {
    const driver = this.authModule.getDriver();
    const session = driver.session({
      defaultAccessMode: neo4j.session[connectionConfig?.accessMode ?? "READ"],
      database: connectionConfig?.database ?? this.database,
    });
    try {
      await session.run("RETURN 1 AS connected", {}, INTROSPECTION_TX_CONFIG);
      return true;
    } catch (error) {
      const wrapped = wrapError(error, classifyNeo4jError);
      // Log only error type — never the full error object which may contain credentials
      console.warn("Connection check failed:", wrapped.type);
      throw wrapped;
    } finally {
      await session.close();
    }
  }
}
