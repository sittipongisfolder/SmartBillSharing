import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";
import { splitTypeLabel } from "@/lib/labels";

// Spec #15 / ticket #56: the three old create pages are gone; each address
// still opens the new screen with its type, so a bookmark keeps working.
// Expected values come from the issue's acceptance criteria.

const OLD_TO_NEW: Array<[string, string]> = [
  ["/open-bill/create-equal", "/open-bill/new?type=equal"],
  ["/open-bill/create-percent", "/open-bill/new?type=percentage"],
  ["/open-bill/create-separated", "/open-bill/new?type=personal"],
];

function target(source: string, rules: Awaited<ReturnType<NonNullable<typeof nextConfig.redirects>>>) {
  return rules.find((r) => r.source === source)?.destination ?? null;
}

describe("old create-bill addresses", () => {
  for (const [from, to] of OLD_TO_NEW) {
    it(`${from} lands on ${to}`, async () => {
      const rules = (await nextConfig.redirects?.()) ?? [];
      expect(target(from, rules)).toBe(to);
    });
  }

  it("is a temporary redirect, so a later change of the new address is not cached by browsers", async () => {
    const rules = (await nextConfig.redirects?.()) ?? [];
    for (const [from] of OLD_TO_NEW) {
      expect(rules.find((r) => r.source === from)?.permanent).toBe(false);
    }
  });
});

describe("the three ways of splitting carry the same name everywhere", () => {
  it("the stored value reads as the name on the chooser and the tabs", () => {
    expect(splitTypeLabel("equal")).toBe("หารเท่ากัน");
    expect(splitTypeLabel("personal")).toBe("ตามรายการ");
    expect(splitTypeLabel("percentage")).toBe("ตามสัดส่วน");
  });
});
