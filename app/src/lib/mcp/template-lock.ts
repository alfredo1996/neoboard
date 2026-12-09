import { and, eq, inArray } from "drizzle-orm";
import { TOOL_PREFIX } from "./tool-params";
import { db } from "@/lib/db";
import { mcpTools } from "@/lib/db/schema";
import { isToolManager } from "@/lib/auth/tool-manager";

/** `saved_<slug>` names by template id, for the library's badge. */
export async function toolNamesByTemplate(
  tenantId: string,
  templateIds: string[],
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  if (templateIds.length === 0) return names;
  const rows = await db
    .select({ templateId: mcpTools.templateId, slug: mcpTools.slug })
    .from(mcpTools)
    .where(
      and(
        eq(mcpTools.tenantId, tenantId),
        inArray(mcpTools.templateId, templateIds),
      ),
    );
  for (const { templateId, slug } of rows) {
    names.set(templateId, [
      ...(names.get(templateId) ?? []),
      `${TOOL_PREFIX}${slug}`,
    ]);
  }
  return names;
}

/**
 * The tools a library template backs, and whether this person manages tools
 * (#2419). A template a tool uses is changed or deleted only by a tool
 * manager: its query is what an assistant runs. Tenant from the session.
 */
export async function templateTools(
  session: { userId: string; tenantId: string; role: string },
  templateId: string,
) {
  const tools = await db
    .select({ id: mcpTools.id, slug: mcpTools.slug })
    .from(mcpTools)
    .where(
      and(
        eq(mcpTools.tenantId, session.tenantId),
        eq(mcpTools.templateId, templateId),
      ),
    );
  const manager = tools.length > 0 && (await isToolManager(session));
  return { tools, manager };
}
