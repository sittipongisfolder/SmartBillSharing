import { headers } from "next/headers";
import { connectMongoDB } from "@/lib/mongodb";
import AuditLog, { type AuditAction, type AuditTargetType } from "@/models/auditLog";
import { blankIfDeleted } from "@/lib/auditErasure";
import { scrubAuditMeta } from "@/lib/auditMeta";

export type AuditActor =
  | { kind: "user"; id: string; email?: string | null }
  | { kind: "guest"; id: string }
  | { kind: "system" };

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
 * stops the action it records. The answer says whether the row was written, for
 * the caller that must not go on without it.
 */
export async function recordAudit(input: {
  actor: AuditActor;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string | null;
  meta?: Record<string, unknown>;
}): Promise<boolean> {
  try {
    await connectMongoDB();
    const { ip, userAgent } = await requestOrigin();
    const actorId =
      input.actor.kind === "user" ? input.actor.id : input.actor.kind === "guest" ? `guest:${input.actor.id}` : "system";
    const row = await AuditLog.create({
      actorId,
      actorEmail: input.actor.kind === "user" ? (input.actor.email ?? null) : null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      meta: scrubAuditMeta(input.meta),
      ip,
      userAgent,
    });
    // The row is there: a failure here is only logged. Deleting the account
    // again cleans the row too.
    await blankIfDeleted(row).catch((error) => console.error("Audit trail check failed:", input.action, error));
    return true;
  } catch (error) {
    console.error("Audit trail write failed:", input.action, error);
    return false;
  }
}

/** The signed-in user as an audit actor. */
export function userActor(user: { id?: string | null; email?: string | null } | null | undefined): AuditActor {
  return user?.id ? { kind: "user", id: String(user.id), email: user.email ?? null } : { kind: "system" };
}
