import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { modelProviders, users } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth/session";
import { decrypt } from "@/lib/crypto/crypto";
import { resolveContainerHost } from "@/lib/connector/container-host";
import { sameTarget } from "./same-target";
import {
  completeWith,
  ProviderError,
  type ModelChoice,
  type ProviderConfig,
  type ProviderKind,
} from "./provider";

/** Cap for Test: one tiny request must answer inside this (#2417). */
export const TEST_TIMEOUT_MS = 15_000;
export const COMPLETE_MAX_TOKENS = 16_000;

/** Thrown by `complete()` when the tenant has saved no provider. */
export class ModelProviderNotConfiguredError extends Error {
  constructor() {
    super("No AI provider is configured for this workspace.");
    this.name = "ModelProviderNotConfiguredError";
  }
}

/** Thrown when rows would go to a provider whose switch is off (#2852). */
export class SummariesOffError extends Error {
  constructor() {
    super("Summaries are off.");
    this.name = "SummariesOffError";
  }
}

/** Thrown when the model named is no tick of the row it would be sent with. */
export class ModelNotOfferedError extends Error {
  constructor() {
    super("That model is not offered.");
    this.name = "ModelNotOfferedError";
  }
}

/** The address is stored and returned in clear, so no user:pass@ in it. */
function hasCredentials(url: string): boolean {
  try {
    const u = new URL(url);
    return u.username !== "" || u.password !== "";
  } catch {
    return false;
  }
}

export const providerBodySchema = z
  .object({
    kind: z.enum(["anthropic", "openai-compatible"]),
    baseUrl: z.string().trim().optional(),
    apiKey: z.string().optional(),
    model: z.string().trim().min(1, "Enter the model id."),
    /** The ticked models, the default first (#2854). Absent: left as saved. */
    models: z
      .array(
        z.object({
          id: z.string().min(1).max(200),
          name: z.string().max(200).optional(),
        }),
      )
      .max(100, "Tick at most 100 models.")
      // One tick each, where it was first ticked.
      .transform((list) => [...new Map(list.map((m) => [m.id, m])).values()])
      .optional(),
    /** Summaries of results (#2852). Absent: left as saved, off when new. */
    allowSummaries: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind !== "openai-compatible") return;
    if (!v.baseUrl || !/^https?:\/\/[^\s/]+/.test(v.baseUrl)) {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "Enter an address that starts with http:// or https://.",
      });
    } else if (hasCredentials(v.baseUrl)) {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "Put the key in the key field, not in the address.",
      });
    }
  });
export type ProviderBody = z.infer<typeof providerBodySchema>;

/** The tenant's saved row, or null. Explicit tenant filter, as everywhere. */
export async function getProviderRow(tenantId: string) {
  const [row] = await db
    .select({
      id: modelProviders.id,
      kind: modelProviders.kind,
      baseUrl: modelProviders.baseUrl,
      credentialsEncrypted: modelProviders.credentialsEncrypted,
      model: modelProviders.model,
      models: modelProviders.models,
      allowSummaries: modelProviders.allowSummaries,
      updatedAt: modelProviders.updatedAt,
      updatedByName: users.name,
    })
    .from(modelProviders)
    .leftJoin(
      users,
      and(eq(users.id, modelProviders.updatedBy), eq(users.tenantId, tenantId)),
    )
    .where(eq(modelProviders.tenantId, tenantId))
    .limit(1);
  return row ? { ...row, models: ticks(row.models) } : null;
}

/** The stored ticks. A hand-edited value of another shape is "none ticked". */
function ticks(stored: ModelChoice[]): ModelChoice[] {
  return Array.isArray(stored)
    ? stored.filter((m) => typeof m?.id === "string")
    : [];
}
export type ProviderRow = NonNullable<
  Awaited<ReturnType<typeof getProviderRow>>
>;

export function decryptKey(encrypted: string | null): string | null {
  if (!encrypted) return null;
  try {
    return decrypt(encrypted);
  } catch {
    // Wrong ENCRYPTION_KEY: say so in words, never the cipher error.
    throw new ProviderError(
      "key_unreadable",
      "The saved key can't be decrypted.",
    );
  }
}

/**
 * The key the form means: a typed one wins; a blank one keeps the stored key,
 * but only for the same kind and address origin, so a saved key never goes to a
 * host the admin has just typed in.
 */
export function effectiveKey(
  body: Pick<ProviderBody, "kind" | "baseUrl" | "apiKey">,
  stored: Pick<ProviderRow, "kind" | "baseUrl" | "credentialsEncrypted"> | null,
): string | null {
  if (body.apiKey) return body.apiKey;
  if (stored && sameTarget(stored, body)) {
    return decryptKey(stored.credentialsEncrypted);
  }
  return null;
}

/** Loopback addresses reach the host from inside a container, as for connections. */
export async function toConfig(c: {
  kind: ProviderKind;
  baseUrl: string | null;
  apiKey: string | null;
  model: string;
}): Promise<ProviderConfig> {
  return {
    ...c,
    baseUrl: c.baseUrl ? await resolveContainerHost(c.baseUrl) : null,
  };
}

/**
 * One completion from the signed-in tenant's provider (#2417). The caller
 * (#2418) owns the signal and its deadline. Throws
 * `ModelProviderNotConfiguredError` when nothing is saved and `ProviderError`
 * (code `auth`, `model`, `unreachable`, `timeout`, ...) when the provider fails.
 * `model` replaces the typed one, and only if it is ticked on the very row it
 * is sent with: else `ModelNotOfferedError` (#2854).
 *
 * `sendingRows` marks a request that carries rows of data (#2852): it goes only
 * if the very row it is sent with allows summaries, and it is called once, when
 * nothing but the send is left.
 */
export async function complete(
  system: string,
  prompt: string,
  signal: AbortSignal,
  model?: string,
  sendingRows?: () => void,
): Promise<string> {
  const { tenantId } = await requireSession();
  const row = await getProviderRow(tenantId);
  if (!row) throw new ModelProviderNotConfiguredError();
  if (sendingRows && !row.allowSummaries) throw new SummariesOffError();
  if (model !== undefined && !row.models.some((m) => m.id === model)) {
    throw new ModelNotOfferedError();
  }
  const config = await toConfig({
    kind: row.kind,
    baseUrl: row.baseUrl,
    apiKey: decryptKey(row.credentialsEncrypted),
    model: model ?? row.model,
  });
  if (sendingRows) {
    // A cancelled request sends nothing, so it must not say it did.
    signal.throwIfAborted();
    sendingRows();
  }
  return completeWith(
    config,
    { system, prompt, maxTokens: COMPLETE_MAX_TOKENS },
    signal,
  );
}
