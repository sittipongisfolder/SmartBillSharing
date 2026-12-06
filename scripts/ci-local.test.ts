import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

// Issue #33: ci:local checks the committed state, but its typecheck job also
// read `.next/types/**` (tsconfig `include`), files an earlier `next build` or
// `next dev` left on disk. The tests run the real script in a throwaway git
// repo whose jobs are stubs except typecheck, a real `tsc` over a tsconfig
// that includes `.next/types` and `next-env.d.ts` as the app's does, with the
// app's own `skipLibCheck`.
const repo = path.resolve(__dirname, "..");
const appSkipLibCheck = ts.readConfigFile(path.join(repo, "tsconfig.json"), ts.sys.readFile).config
  ?.compilerOptions?.skipLibCheck;
const tsc = path.join(repo, "node_modules", "typescript", "bin", "tsc").split(path.sep).join("/");

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, file: string, text: string) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

// A committed project whose only real job is typecheck, plus files a build or
// dev run leaves and git ignores: stale ones under .next/types and, when given,
// next-env.d.ts.
function fixture(committedCode: string, staleTypes: Record<string, string>, nextEnv?: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ci-local-33-"));
  fixtures.push(root);
  cpSync(path.join(repo, "scripts", "ci-local.mjs"), path.join(root, "scripts", "ci-local.mjs"));
  const noop = "node -e 0";
  write(root, "package.json", JSON.stringify({
    name: "ci-local-fixture",
    private: true,
    scripts: { lint: noop, typecheck: `node "${tsc}" --noEmit`, test: noop, build: noop },
  }));
  write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, skipLibCheck: appSkipLibCheck, types: [] },
    include: ["next-env.d.ts", "**/*.ts", ".next/types/**/*.ts"],
  }));
  write(root, ".gitignore", ".next/\nnext-env.d.ts\n");
  write(root, "index.ts", committedCode);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=ci", "-c", "user.email=ci@example.invalid", ...args], {
      cwd: root,
      stdio: "pipe",
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "fixture");
  for (const [file, text] of Object.entries(staleTypes)) write(root, path.join(".next", "types", file), text);
  if (nextEnv !== undefined) write(root, "next-env.d.ts", nextEnv);
  return root;
}

function run(root: string, args: string[]) {
  const r = spawnSync(args[0], args.slice(1), { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
  return { status: r.status, out: r.stdout + r.stderr };
}
const ciLocal = (root: string) => run(root, ["node", "scripts/ci-local.mjs"]);

describe("ci:local ignores what an earlier build left in .next/types (#33)", () => {
  it("passes typecheck on a clean commit despite a stale file pointing at a page that no longer exists", () => {
    const root = fixture("export const total: number = 1;\n", {
      "app/dashboard/page.ts":
        'import * as entry from "../../../../app/dashboard/page.js";\nexport type Entry = typeof entry;\n',
    });
    // The fixture reproduces the report: typecheck on its own reads the stale file.
    expect(run(root, ["npm", "run", "typecheck"]).out).toContain("TS2307");

    const r = ciLocal(root);
    expect(r.out).toContain("typecheck: passed");
    expect(r.status).toBe(0);
  }, 120_000);

  it("fails typecheck when only a stale file declares what the committed code uses", () => {
    const root = fixture("export const total: number = STALE_GLOBAL;\n", {
      "stale.d.ts": "declare const STALE_GLOBAL: number;\n",
    });

    const r = ciLocal(root);
    expect(r.out).toContain("typecheck: FAILED");
    expect(r.status).not.toBe(0);
  }, 120_000);

  it("passes typecheck when next-env.d.ts from an earlier dev run references the removed routes.d.ts", () => {
    // Next 15.5 writes this reference into next-env.d.ts on every `next dev` or
    // `next build`; the file is gitignored, so it outlives the folder ci:local removes.
    const root = fixture(
      "export const total: number = 1;\n",
      { "routes.d.ts": "export {};\n" },
      '/// <reference path="./.next/types/routes.d.ts" />\n',
    );

    const r = ciLocal(root);
    expect(r.out).toContain("typecheck: passed");
    expect(r.status).toBe(0);
  }, 120_000);
});
