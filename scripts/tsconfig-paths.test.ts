import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Issue #30: `baseUrl` is deprecated in TypeScript 6 and ignored in 7. `paths`
// alone must still resolve "@/..." imports, so the tests read tsconfig.json
// the way the compiler does and resolve a real module through it.
// Only the first test is red on the old config; the second is a guard that
// the alias keeps resolving (also under a later TypeScript bump).
const root = path.resolve(__dirname, "..");
const configPath = path.join(root, "tsconfig.json");

function loadOptions() {
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  expect(read.error).toBeUndefined();
  return ts.parseJsonConfigFileContent(read.config, ts.sys, root).options;
}

describe("tsconfig.json", () => {
  it("does not set the deprecated baseUrl", () => {
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(read.config.compilerOptions).not.toHaveProperty("baseUrl");
  });

  it("still resolves an @/ import through paths alone", () => {
    const options = loadOptions();
    const result = ts.resolveModuleName(
      "@/lib/money",
      path.join(root, "app", "page.tsx"),
      options,
      ts.sys,
    );
    expect(result.resolvedModule?.resolvedFileName).toBe(
      path.join(root, "lib", "money.ts").split(path.sep).join("/"),
    );
  });
});
