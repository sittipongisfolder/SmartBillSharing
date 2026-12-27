import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Issue #29: from a shell that opens at `c:\repo` (lower-case drive), Vitest
// found no tests. The runner is loaded under the spelling of the working
// directory (`c:\repo\...`), but Vite resolves the test file's `import "vitest"`
// to the on-disk spelling (`C:\repo\...`). Node treats the two as different
// modules, so `describe` talks to a runner that never started. Pointing the
// `vitest` import at the working directory's drive-letter case makes both sides
// one module. A no-op when the shell already uses the on-disk case.
const vitestEntry = path.join(
  path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "dist",
  "index.js",
);
// Only the letter's case is borrowed from cwd, and only when it is the same drive.
const sameDriveCaseAsCwd = (p: string) => {
  const cwdDrive = process.cwd().slice(0, 1);
  return /^[A-Za-z]:/.test(p) && cwdDrive.toLowerCase() === p[0].toLowerCase()
    ? cwdDrive + p.slice(1)
    : p;
};

export default defineConfig({
  // tsconfig says jsx "preserve" (Next compiles it); tests that import a layout
  // need JSX compiled.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: [
      { find: /^vitest$/, replacement: sameDriveCaseAsCwd(vitestEntry) },
      // Same alias as tsconfig.json "paths", so tests import "@/lib/..." like the app does.
      { find: "@", replacement: fileURLToPath(new URL(".", import.meta.url)) },
    ],
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
