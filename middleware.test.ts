import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-auth/middleware", () => ({ withAuth: () => () => undefined }));

import { config } from "@/middleware";

describe("the sign-in gate", () => {
  it("covers every section of the signed-in app", () => {
    // A folder under app/(user) is a page for accounts only: one left out opens without a session.
    const sections = readdirSync(path.join(__dirname, "app", "(user)"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `/${entry.name}/:path*`);
    expect(sections).toContain("/lunch/:path*");
    for (const section of sections) expect(config.matcher).toContain(section);
  });
});
