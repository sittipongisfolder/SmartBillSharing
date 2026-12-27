import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Issue #29: Vitest found no tests when started from a lower-case drive path
// (c:\repo) on Windows. A shell that opens at c:\ must still run the suite.
// Runs the real CLI in a child process, once per drive-letter case.
const repo = process.cwd();
const drive = /^[A-Za-z]:/.exec(repo)?.[0];

describe.skipIf(process.platform !== "win32" || !drive)(
  "vitest from a drive path of either case (#29, Windows only)",
  () => {
    const targets = ["lib/money.test.ts", "app/api/admin/non-admin.test.ts"];
    for (const letter of ["c", "C"]) for (const target of targets) {
      it(`runs ${target} from a ${letter}: working directory`, () => {
        const cwd = letter + repo.slice(1);
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          VITE_CONFIG_NATIVE_IGNORE_WARNING: "true",
        };
        delete (env as Record<string, unknown>).VITEST;
        delete (env as Record<string, unknown>).VITEST_WORKER_ID;
        delete (env as Record<string, unknown>).VITEST_POOL_ID;
        const r = spawnSync(
          process.execPath,
          ["node_modules/vitest/vitest.mjs", "run", target],
          { cwd, env, encoding: "utf8" },
        );
        const out = r.stdout + r.stderr;
        expect(out).toMatch(/Tests\s+\d+ passed/);
        expect(out).not.toMatch(/no tests|failed/i);
        expect(r.status).toBe(0);
      }, 60_000);
    }
  },
);
