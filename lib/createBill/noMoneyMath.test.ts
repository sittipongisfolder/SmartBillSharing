import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Spec #15 / ticket #49: the money rules come only from lib/money.ts. A rounding
// or formatting call written here would be a second copy of those rules.
const forbidden: Array<[RegExp, string]> = [
  [/Math\.(round|floor|ceil|trunc)\b/, "Math.round/floor/ceil/trunc"],
  [/\.toFixed\(/, ".toFixed("],
  [/Number\.EPSILON/, "Number.EPSILON"],
  [/\bparseFloat\(/, "parseFloat("],
  [/\.toLocaleString\(/, ".toLocaleString("],
  [/Math\.(min|max|abs)\b/, "Math.min/max/abs"],
  [/\.reduce\(/, ".reduce("],
  // + - * / on a value named satang (a += counts too).
  [/atang\w*\]?\s*[-+*/]|[-+*/]\s*\w*atang/i, "arithmetic on satang"],
];

// lib/charges (ticket #87) keeps the same rule.
describe.each([
  { name: "lib/createBill", dir: __dirname, atLeast: 6 },
  { name: "lib/charges", dir: path.join(__dirname, "..", "charges"), atLeast: 2 },
])("$name holds no money arithmetic of its own", ({ dir, atLeast }) => {
  const sources = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "testData.ts");

  it("has source files to check", () => {
    expect(sources.length).toBeGreaterThanOrEqual(atLeast);
  });

  for (const file of sources) {
    it(`${file} does no money arithmetic itself`, () => {
      const code = readFileSync(path.join(dir, file), "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*") && !line.trim().startsWith("/*"))
        .join("\n");
      for (const [pattern, label] of forbidden) {
        expect(pattern.test(code), `${file} uses ${label}`).toBe(false);
      }
    });
  }
});
