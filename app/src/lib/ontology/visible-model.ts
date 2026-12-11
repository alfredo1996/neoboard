import { and, eq } from "drizzle-orm";
import type { SchemaTerm } from "@neoboard/connection";
import { db } from "@/lib/db";
import { ontologyTerms, type UserRole } from "@/lib/db/schema";
import { liveTermsById, usableConnections } from "@/lib/ontology/concepts";
import {
  GroundingStructureUnavailableError,
  visibleOf,
} from "@/lib/ontology/grounding";
import { mergeTerms, type OntologyTerm } from "@/lib/ontology/merge";

type Session = { userId: string; role: UserRole; tenantId: string };

export interface VisibleModel {
  /** The connection's connector, from its stored row. */
  type: string;
  /** The connector's own terms, hidden or not: joins and keys come from here. */
  terms: SchemaTerm[];
  /** What the caller may see of this connection's Model, with display names. */
  visible: OntologyTerm[];
}

/**
 * One connection's Model as the caller may see it (#1696): live terms with the
 * stored meaning laid over, hidden and orphaned terms dropped. `null` when the
 * caller cannot use the connection. Throws `GroundingStructureUnavailableError`
 * when its structure cannot be read. Reads this connection only.
 */
export async function getVisibleModel(
  session: Session,
  connectionId: string,
): Promise<VisibleModel | null> {
  const [connection] = await usableConnections(session, [connectionId]);
  if (!connection) return null;
  const [stored, live] = await Promise.all([
    db
      .select()
      .from(ontologyTerms)
      .where(
        and(
          eq(ontologyTerms.tenantId, session.tenantId),
          eq(ontologyTerms.connectionId, connectionId),
        ),
      ),
    liveTermsById([connection]),
  ]);
  const terms = live.get(connectionId);
  if (!terms) throw new GroundingStructureUnavailableError(connectionId);
  return {
    type: connection.type,
    terms,
    visible: visibleOf(mergeTerms(terms, stored)),
  };
}
