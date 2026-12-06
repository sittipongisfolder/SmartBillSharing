import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // tsconfig says jsx "preserve" (Next compiles it); tests that import a layout
  // need JSX compiled.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    // Same alias as tsconfig.json "paths", so tests import "@/lib/..." like the app does.
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
