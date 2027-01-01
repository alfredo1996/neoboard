import { decryptJson } from "@/lib/crypto/crypto";
import {
  executeQuery,
  toConnectorAccessMode,
} from "@/lib/query/query-executor";
import type { ConnectionCredentials } from "@/lib/query/query-executor";
import { runPipeline } from "@/lib/query/pipeline";
import type { QueryContext } from "@/lib/query/pipeline-types";
import type { QueryPriority } from "@/lib/query/scheduler";

export interface ReadQueryInput {
  connection: {
    id: string;
    type: string;
    configEncrypted: string;
    allowPerCardDb: boolean;
  };
  userId: string;
  tenantId: string;
  query: string;
  params?: Record<string, unknown>;
  /** Per-card database override; honoured only where the connection allows it. */
  database?: string;
  /** Fewer rows than the connection's cap, never more (the executor clamps). */
  rowLimit?: number;
  priority: QueryPriority;
  requestId?: string;
  signal?: AbortSignal;
  /** Keep a database's error text out of the query log (#2852). */
  hideErrorText?: boolean;
}

/**
 * Run one read-only query for a user on a connection they may already use:
 * decrypt, apply the per-card database, queue through the pipeline, execute
 * with `accessMode: "read"`. The query text is never changed. Shared by
 * `POST /api/query` and the MCP `run_query` tool (#1694); the caller decides
 * who may use the connection.
 */
export async function runReadQuery(input: ReadQueryInput) {
  const { connection } = input;
  const credentials = decryptJson<ConnectionCredentials>(
    connection.configEncrypted,
  );

  // Apply per-card database override if the connection allows it. A
  // view-level request gets here only with the database its widget saves.
  const effectiveCredentials =
    input.database && connection.allowPerCardDb
      ? { ...credentials, database: input.database }
      : credentials;

  const metadata: Record<string, unknown> = { priority: input.priority };
  if (input.requestId) metadata.requestId = input.requestId;
  if (input.hideErrorText) metadata.hideErrorText = true;

  const ctx: QueryContext = {
    query: input.query,
    params: input.params ?? {},
    connectionId: connection.id,
    connectionType: connection.type,
    userId: input.userId,
    tenantId: input.tenantId,
    accessMode: "read",
    metadata,
    // The browser left: queued work is withdrawn, running work cancelled
    // on the database (#2444). Reads only: nothing here writes.
    signal: input.signal,
  };

  const queryStart = performance.now();
  const result = await runPipeline(ctx, async (pipelineCtx) => {
    // Pass the intent through to the connector instead of relying on
    // the connection-config default (#1044). This path is read-only.
    return executeQuery(
      pipelineCtx.connectionType,
      effectiveCredentials,
      { query: pipelineCtx.query, params: pipelineCtx.params },
      {
        accessMode: toConnectorAccessMode(pipelineCtx.accessMode),
        rowLimit: input.rowLimit,
        signal: pipelineCtx.signal,
      },
    );
  });
  return {
    ...result,
    serverDurationMs: Math.round(performance.now() - queryStart),
    schedulerWaitMs: ctx.metadata.schedulerWaitMs,
    database: effectiveCredentials.database,
  };
}
