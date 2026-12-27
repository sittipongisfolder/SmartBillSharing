import { describe, expect, it } from "vitest";
import { ACCESS_LINK_LIFETIME_MS, INVITE_LIFETIME_MS, inviteExpiresAt, isInviteExpired } from "@/lib/inviteExpiry";

const now = new Date("2026-12-04T12:00:00Z");

describe("isInviteExpired", () => {
  it("gives an old row a guest already joined through the guest-link lifetime, not the unused one", () => {
    const guestId = "g1";
    const created = new Date(now.getTime() - INVITE_LIFETIME_MS - 1000);
    expect(isInviteExpired({ createdAt: created }, now)).toBe(true);
    expect(isInviteExpired({ createdAt: created, guestId }, now)).toBe(false);
    expect(inviteExpiresAt({ createdAt: created, guestId })?.getTime()).toBe(created.getTime() + ACCESS_LINK_LIFETIME_MS);
    const stale = new Date(now.getTime() - ACCESS_LINK_LIFETIME_MS - 1000);
    expect(isInviteExpired({ createdAt: stale, guestId }, now)).toBe(true);
    expect(isInviteExpired({ guestId }, now)).toBe(true);
  });

  it("treats an old row with neither expiresAt nor createdAt as expired", () => {
    expect(isInviteExpired({}, now)).toBe(true);
    expect(isInviteExpired({ expiresAt: null, createdAt: null }, now)).toBe(true);
  });

  it("gives an old row with no expiresAt the lifetime from its createdAt", () => {
    const fresh = new Date(now.getTime() - INVITE_LIFETIME_MS + 1000);
    const stale = new Date(now.getTime() - INVITE_LIFETIME_MS - 1000);
    expect(isInviteExpired({ createdAt: fresh }, now)).toBe(false);
    expect(isInviteExpired({ createdAt: stale }, now)).toBe(true);
  });

  it("expires exactly at the limit", () => {
    const atLimit = new Date(now.getTime() - INVITE_LIFETIME_MS);
    expect(isInviteExpired({ createdAt: atLimit }, now)).toBe(true);
    expect(isInviteExpired({ expiresAt: now }, now)).toBe(true);
  });

  it("uses a stored expiresAt as is", () => {
    const future = new Date(now.getTime() + 1000);
    const past = new Date(now.getTime() - 1000);
    expect(isInviteExpired({ expiresAt: future, createdAt: new Date(0) }, now)).toBe(false);
    expect(isInviteExpired({ expiresAt: past, createdAt: now }, now)).toBe(true);
  });

  it("treats an invalid date as expired", () => {
    expect(isInviteExpired({ expiresAt: new Date("nope") }, now)).toBe(true);
  });
});
