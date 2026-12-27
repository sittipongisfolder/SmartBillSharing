# SmartBill

Split a bill with a group and collect what each person owes.

**Live app:** https://smart-bill-sharing.vercel.app

## What it does

- **Three ways to split:** equally, by percentage, or item by item.
- **Receipt OCR:** upload a photo of the receipt and the items and prices are filled in for you (Typhoon OCR).
- **PromptPay QR:** each person gets a QR code for exactly their share.
- **Payment-slip checks:** an uploaded transfer slip is checked against the bill (SlipOK), so the owner sees who has really paid. A slip can pay only once.
- **Guests without an account:** the owner shares an invite link; a guest opens it, picks their name and pays.
- **Friends and notifications:** add friends, get in-app notifications, and link a LINE account for reminders, including a daily summary of unpaid bills.
- **Settings in one place:** receiving account, PromptPay, LINE, password, and signing out every other device; a checklist on the home page says what the account still lacks.
- **Admin area** (`/admin`, for accounts with the admin role): an overview, users (send a reset link, sign out everywhere, change role, suspend or restore), bills (mark a share paid, rename, delete), and the audit trail with filters and CSV export.
- **Audit trail:** every sign-in, account change, bill change and admin action is recorded, without passwords or tokens, and kept for a year.

## Tech stack

Next.js 15 (App Router) · React 19 · TypeScript · NextAuth 4 · Mongoose 9 on MongoDB · Tailwind CSS 4 · Cloudinary for images · Vitest · deployed on Vercel.

## Run it locally

Requirements: Node.js 22.12 or newer and a MongoDB you can write to.

```bash
npm install
cp .env.example .env.local     # or: vercel env pull .env.local
# in .env.local, point MONGODB_URI at a local MongoDB and set
# NEXTAUTH_URL=http://localhost:3000
docker run -d --name smartbill-mongo -p 127.0.0.1:27017:27017 mongo:7.0
npm run dev                    # http://localhost:3000
```

### Environment variables

`.env.example` lists every variable and what it is for. Only the first group is needed to sign in and create bills; each other group turns on one feature. OCR, slip checks, images and LINE call the real services with whatever keys you give them.

| Feature | Variables |
| --- | --- |
| Core | `MONGODB_URI`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL` (`http://localhost:3000` locally) |
| Previews on Vercel | `PREVIEW_MONGODB_URI`: a database for previews. Without it a preview has none; it never uses `MONGODB_URI` |
| Images | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Receipt OCR | `TYPHOON_API_KEY`; optional `TYPHOON_BASE_URL`, `TYPHOON_OCR_MODEL`, `TYPHOON_TEXT_MODEL` |
| Slip checks | `SLIPOK_API_KEY`, `SLIPOK_BRANCH_ID` |
| LINE | `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`, `LINE_LINK_CODE_SALT` |
| Links in messages | `PUBLIC_APP_URL` (the app's public address) |
| Invite links | `INVITE_TOKEN_SECRET` (falls back to `NEXTAUTH_SECRET`) |
| Daily cron | `CRON_SECRET` (Vercel runs `/api/cron/daily-unpaid-summary` every day at 09:00 UTC) |
| Confirmation and password-reset email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |

Without SMTP, the confirmation and password-reset links are printed in the server log instead of being emailed (in development only). In production, registration is refused until SMTP is set: an account is created only from the emailed link (`docs/adr/0003-an-account-exists-only-after-its-email-is-verified.md`).

To make an account an admin, set its `role` to `"admin"` in the `users` collection; after that, admins can promote others from `/admin/users`.

## Commands

| What | Command |
| --- | --- |
| Dev server | `npm run dev` |
| Lint | `npm run lint` |
| Typecheck | `npm run typecheck` |
| Unit tests | `npm test` |
| Full check (lint, typecheck, tests, build) on the committed state | `npm run ci:local` |

Unit tests sit next to the code they test (`lib/money.test.ts`).

## How money is handled

- Amounts are baht with two decimals; all splitting is done in whole satang, so the shares always add up to the bill total (`lib/money.ts`).
- The server works out an equal split itself and checks every other split adds up to the total before a bill is published.
- An item nobody was picked for is the owner's.
- Someone who has paid keeps their amount: the owner has to set them back to unpaid before changing it.
- A bill split by item, or one with guests, can change only its title and note once it is published.

## Guests and LINE

- Guests reach a bill only through its guest access link, and can only pay their own share.
- Guests cannot link a LINE account; linking, status checks and unlinking are for registered users only. A user links by sending `LINK <code>` to the LINE account; wrong codes are rate-limited.

## Contributing

This is a personal project. Issues and pull requests are limited to collaborators, but you are welcome to read the code.
