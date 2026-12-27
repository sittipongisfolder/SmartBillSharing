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

// + - * / on a value named like an amount in baht (`row.amount - x`, `a += total`),
// looked for outside plain strings. The spaces leave a sign (`-view.gap`) alone.
const BAHT = String.raw`\w*(?:amount|total|price|share|gap|difference|baht|itemsSum)s?`;
const inStrings = /"[^"\n]*"|'[^'\n]*'/g;
const arithmeticOnBaht = [new RegExp(String.raw`\b${BAHT}[\])]*\s+[-+*/]=?\s`, "i"), new RegExp(String.raw`[\w\])]\s+[-+*/]=?\s+(?:[\w[\]]+\??\.)*${BAHT}\b`, "i")];

const code = (source: string) =>
  source
    .split("\n")
    .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*") && !line.trim().startsWith("/*"))
    .join("\n");
const faults = (source: string) => {
  const text = code(source);
  const labels = forbidden.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
  const bare = text.replace(inStrings, '""');
  return arithmeticOnBaht.some((pattern) => pattern.test(bare)) ? [...labels, "arithmetic on baht"] : labels;
};

/** Not money: the width of a person's piece of the percent bar. Each must be there, so the list cannot go stale. */
const allowed: Record<string, string> = { "PercentRows.tsx": "Math.min(row.percent, 100)" };

it.each(["row.amount - x", "x + row.amount", "total.total * 2", "a += line.price", "computed.percentGap / 100", "rows[0].amount + 1"])("catches %s", (sample) => {
  expect(faults(`const y = ${sample};`)).toContain("arithmetic on baht");
});

it.each(["formatAmount(-view.gap)", 'className="amount - total"', "import * as total from", "gap > 0", "`${row.amount}-x`"])("lets %s pass", (sample) => {
  expect(faults(sample)).toEqual([]);
});

// lib/charges (ticket #87) keeps the same rule.
describe.each([
  { name: "lib/createBill", dir: __dirname, atLeast: 6 },
  { name: "lib/charges", dir: path.join(__dirname, "..", "charges"), atLeast: 2 },
  // Ticket #89: the form draws what the calculation gives.
  { name: "components/createBill", dir: path.join(__dirname, "..", "..", "components", "createBill"), atLeast: 6 },
])("$name holds no money arithmetic of its own", ({ dir, atLeast }) => {
  const sources = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && f !== "testData.ts");

  it("has source files to check", () => {
    expect(sources.length).toBeGreaterThanOrEqual(atLeast);
  });

  for (const file of sources) {
    it(`${file} does no money arithmetic itself`, () => {
      const source = readFileSync(path.join(dir, file), "utf8");
      const exception = allowed[file];
      if (exception) expect(source.split(exception), `${file} has its one exception once`).toHaveLength(2);
      expect(faults(exception ? source.replace(exception, "") : source)).toEqual([]);
    });
  }
});
