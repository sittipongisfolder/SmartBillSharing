import { describe, expect, it } from "vitest";
import {
  announceServerEnd,
  announceSignOut,
  isSignOutMessage,
  nextSessionEndCause,
  readSessionState,
  sessionEndRedirect,
  type SessionEndCause,
} from "@/lib/client/sessionEnd";

// Issue #60: the "session expired" banner (/login?sessionExpired=1) is for a
// session the server ended, not for a person who pressed "sign out".
describe("sessionEndRedirect", () => {
  const ended = { signedOutOnPurpose: false, pathname: "/history", returnTo: "/history?billId=1" };

  it("sends a session ended by the server (expiry, suspension, another device) to login with the banner", () => {
    expect(sessionEndRedirect(ended)).toBe("/login?sessionExpired=1&callbackUrl=%2Fhistory%3FbillId%3D1");
  });

  it("sends a window signed out on purpose from another window to login without the banner", () => {
    expect(sessionEndRedirect({ ...ended, signedOutOnPurpose: true })).toBe("/login?callbackUrl=%2Fhistory%3FbillId%3D1");
  });

  it("does nothing on the login page", () => {
    expect(sessionEndRedirect({ ...ended, pathname: "/login" })).toBeNull();
  });
});

describe("isSignOutMessage", () => {
  // The message next-auth's signOut() writes to localStorage for the other windows.
  const signOut = JSON.stringify({ event: "session", data: { trigger: "signout" }, timestamp: 1 });

  it("recognises another window's sign-out", () => {
    expect(isSignOutMessage("nextauth.message", signOut)).toBe(true);
  });

  it("ignores a session refresh, another key and a broken value", () => {
    const refresh = JSON.stringify({ event: "session", data: { trigger: "getSession" }, timestamp: 1 });
    expect(isSignOutMessage("nextauth.message", refresh)).toBe(false);
    expect(isSignOutMessage("other.key", signOut)).toBe(false);
    expect(isSignOutMessage("nextauth.message", "{not json")).toBe(false);
    expect(isSignOutMessage("nextauth.message", null)).toBe(false);
  });
});

describe("nextSessionEndCause", () => {
  const signOut = JSON.stringify({ event: "session", data: { trigger: "signout" }, timestamp: 1 });

  // The key and value an announcement writes, caught from a stand-in storage.
  const writeOf = (announce: typeof announceServerEnd): [string, string] => {
    let write: [string, string] = ["", ""];
    announce({ setItem: (key, value) => void (write = [key, value]) });
    return write;
  };
  const serverEndWrite = () => writeOf(announceServerEnd);

  // Plays storage events through nextSessionEndCause, then asks where the window goes.
  const redirectAfter = (events: [string, string][]) => {
    const cause = events.reduce<SessionEndCause>((c, [k, v]) => nextSessionEndCause(c, k, v), null);
    return sessionEndRedirect({ signedOutOnPurpose: cause === "onPurpose", pathname: "/history", returnTo: "/history" });
  };

  it("keeps the banner when the other window signed out because the server ended the session", () => {
    // SecurityBlocks' keepThisSession: "sign out other devices" or a password change that ended this browser too.
    expect(redirectAfter([serverEndWrite(), ["nextauth.message", signOut]])).toBe("/login?sessionExpired=1&callbackUrl=%2Fhistory");
  });

  it("drops the banner when the other window signed out on purpose", () => {
    expect(redirectAfter([["nextauth.message", signOut]])).toBe("/login?callbackUrl=%2Fhistory");
  });

  it("drops the banner when the session is seen gone before next-auth's message came (#73)", () => {
    expect(redirectAfter([writeOf(announceSignOut)])).toBe("/login?callbackUrl=%2Fhistory");
  });

  it("keeps the banner when the server ended the session, whichever message came first", () => {
    expect(redirectAfter([writeOf(announceSignOut), serverEndWrite()])).toContain("sessionExpired=1");
    expect(redirectAfter([serverEndWrite(), writeOf(announceSignOut)])).toContain("sessionExpired=1");
  });

  it("keeps the banner when no other window said anything (expiry, suspension, another device)", () => {
    expect(redirectAfter([])).toBe("/login?sessionExpired=1&callbackUrl=%2Fhistory");
  });
});

describe("readSessionState (#144)", () => {
  const answering = (answer: () => Response | Promise<Response>) => readSessionState((async () => answer()) as typeof fetch);

  it.each<[string, () => Response | Promise<Response>, string]>([
    ["a session with a user", () => Response.json({ user: { id: "1" }, expires: "x" }), "live"],
    ["next-auth's empty answer", () => Response.json({}), "ended"],
    ["null", () => Response.json(null), "ended"],
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch")), "unknown"],
    ["a server error", () => Response.json({}, { status: 500 }), "unknown"],
    ["a page of a hotel's Wi-Fi", () => new Response("<html>"), "unknown"],
  ])("%s", async (_name, answer, state) => {
    expect(await answering(answer)).toBe(state);
  });
});
