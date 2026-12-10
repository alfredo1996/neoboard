import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { requireSession } from "@/lib/auth/session";
import { handleRouteError, unauthorized } from "@/lib/api/api-utils";
import { createMcpServer } from "@/lib/mcp/tools";
import { registerSavedTools } from "@/lib/mcp/saved-tools";
import { logRoute } from "@/lib/api/log-route";

/**
 * MCP server, stateless Streamable HTTP, JSON answers (#1694). Key only: an
 * `nb_` key in `Authorization: Bearer`, so an agent holding a browser cookie
 * is not let in through the side door. The key resolves through
 * `requireSession()` like every API route.
 */
export async function POST(request: Request) {
  return logRoute(request, "mcp", () => handle(request));
}

async function handle(request: Request): Promise<Response> {
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer nb_")) return unauthorized();
  try {
    const session = await requireSession();
    // One server and transport per request: nothing is kept between calls.
    // ponytail: a client cancelling a call sends `notifications/cancelled` in a
    // separate POST (SDK client, protocol.js) and does not abort the call's own
    // HTTP request, so only a dropped connection reaches `request.signal`. A
    // cancelled query can hold one scheduler slot until the driver's timeout;
    // the per-user caps bound it. Upgrade: a request-id registry shared across
    // requests, if that ever matters.
    const server = createMcpServer(session, request);
    await registerSavedTools(server, session, request);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return await transport.handleRequest(request);
  } catch (error) {
    return handleRouteError(error, "MCP request failed");
  }
}

const methodNotAllowed = () =>
  new Response(null, { status: 405, headers: { Allow: "POST" } });

// No server-initiated stream and no session to end: stateless.
export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
