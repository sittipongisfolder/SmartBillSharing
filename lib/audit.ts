import { headers } from "next/headers";
import { connectMongoDB } from "@/lib/mongodb";
import AuditLog, { type AuditAction, type AuditTargetType } from "@/models/auditLog";

export type AuditActor =
  | { kind: "user"; id: string; email?: string | null }
  | { kind: "guest"; id: string }
  | { kind: "system" };

/** Words that must never reach the trail, whatever a caller puts in `meta`. */
const SECRET_KEYS = /pass(word)?|token|secret|key|code|otp/i;

function scrub(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!meta) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SECRET_KEYS.test(k)) continue;
    out[k] = typeof v === "string" ? v.slice(0, 300) : v;
  }
  return out;
}

async function requestOrigin(): Promise<{ ip: string | null; userAgent: string | null }> {
  try {
    const h = await headers();
    return {
      ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null,
      userAgent: h.get("user-agent")?.slice(0, 300) ?? null,
    };
  } catch {
    // Outside a request (a script): no address to record.
    return { ip: null, userAgent: null };
  }
}

/**
 * Adds one row to the audit trail. Best effort: a failure is logged and never
 * stops the action it records.
 */
export async function recordAudit(input: {
  actor: AuditActor;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string | null;
  meta?: Record<string, unknown>;
}): Promise<void> {
  try {
    await connectMongoDB();
    const { ip, userAgent } = await requestOrigin();
    const actorId =
      input.actor.kind === "user" ? input.actor.id : input.actor.kind === "guest" ? `guest:${input.actor.id}` : "system";
    await AuditLog.create({
      actorId,
      actorEmail: input.actor.kind === "user" ? (input.actor.email ?? null) : null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      meta: scrub(input.meta),
      ip,
      userAgent,
    });
  } catch (error) {
    console.error("Audit trail write failed:", input.action, error);
  }
}

/** The signed-in user as an audit actor. */
export function userActor(user: { id?: string | null; email?: string | null } | null | undefined): AuditActor {
  return user?.id ? { kind: "user", id: String(user.id), email: user.email ?? null } : { kind: "system" };
}
