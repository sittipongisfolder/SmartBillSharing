import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { splitTypeLabel } from "@/lib/labels";

// Ticket #56 review: the chooser and the tab switch must read the shared
// names, not keep their own copies, so a rename changes every screen.
describe("split names are read from lib/labels", () => {
  for (const file of ["components/createBill/kit.tsx", "app/(user)/open-bill/page.tsx"]) {
    it(`${file} reads splitTypeLabel and holds no copy of the names`, () => {
      const src = readFileSync(file, "utf8");
      expect(src).toContain("splitTypeLabel");
      for (const t of ["equal", "personal", "percentage"]) {
        const name = splitTypeLabel(t);
        expect(src).not.toMatch(new RegExp(`["'\x60]${name}["'\x60]`));
      }
    });
  }
});
