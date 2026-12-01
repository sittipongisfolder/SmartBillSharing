// npm run ci:local: the full check, run on the committed state only.
// Refuses to start while tracked files have uncommitted changes, so a pass
// means the commit passed, not the working tree. Vercel also builds every push.
import { execSync } from "node:child_process";

const run = (cmd) => execSync(cmd, { stdio: "inherit" });

const dirty = execSync("git status --porcelain --untracked-files=no", { encoding: "utf8" }).trim();
if (dirty) {
  console.error("ci:local checks the commit: commit or stash these changes first:\n" + dirty);
  process.exit(1);
}

const head = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
const jobs = ["lint", "typecheck", "test", "build"];
const results = [];
for (const job of jobs) {
  console.log(`\n=== ${job} ===`);
  try {
    run(`npm run ${job}`);
    results.push(`${job}: passed`);
  } catch {
    results.push(`${job}: FAILED`);
    break;
  }
}

console.log(`\n=== ci:local on ${head} ===\n` + results.join("\n"));
if (results.length < jobs.length || results.some((r) => r.endsWith("FAILED"))) process.exit(1);
