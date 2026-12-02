# SmartBill

A web app for splitting a bill in a group: receipt OCR, PromptPay QR,
payment-slip checks and LINE notifications. Next.js 15 (App Router) +
TypeScript, NextAuth, Mongoose on MongoDB, deployed on Vercel.

## Commands

| What | Command |
| --- | --- |
| Dev server | `npm run dev` (http://localhost:3000) |
| Lint | `npm run lint` |
| Typecheck | `npm run typecheck` |
| Unit tests | `npm test` (Vitest; one file: `npx vitest run lib/billStatus.test.ts`) |
| Full check | `npm run ci:local` (strict dependency resolution, lint, typecheck, test, build on the committed state; run it before every push) |

Tests sit next to the code they test as `*.test.ts` and import with the
`@/` alias, as the app does.

## Local setup

- `vercel env pull .env.local` fills the environment variables from Vercel.
- For local work, point `MONGODB_URI` at a local MongoDB (for example
  `mongodb://127.0.0.1:27017/smartbill`) and set
  `NEXTAUTH_URL=http://localhost:3000`, so local work never writes to
  production data.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues on `sittipongisfolder/SmartBillSharing`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
