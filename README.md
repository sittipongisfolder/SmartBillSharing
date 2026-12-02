# SmartBill

Split a bill with a group and collect what each person owes.

**Live app:** https://smart-bill-sharing.vercel.app

## What it does

- **Three ways to split:** equally, by percentage, or item by item.
- **Receipt OCR:** upload a photo of the receipt and the items and prices are filled in for you (Typhoon OCR).
- **PromptPay QR:** each person gets a QR code for exactly their share.
- **Payment-slip checks:** an uploaded transfer slip is checked against the bill (SlipOK), so the owner sees who has really paid.
- **Guests without an account:** the owner shares an invite link; a guest opens it, picks their name and pays.
- **Friends and notifications:** add friends, get in-app notifications, and link a LINE account for reminders, including a daily summary of unpaid bills.
- **Admin pages:** overview, users, bills and activity for administrators.

## Tech stack

Next.js 15 (App Router) · React 19 · TypeScript · NextAuth 4 · Mongoose 7 on MongoDB · Tailwind CSS 4 · Cloudinary for images · Vitest · deployed on Vercel.

## Run it locally

Requirements: Node.js 22.12 or newer and a MongoDB you can write to (for example `docker run -d -p 127.0.0.1:27017:27017 mongo:7.0`).

```bash
npm install
# create .env.local with the variables below
npm run dev   # http://localhost:3000
```

### Environment variables

Put these in `.env.local`. Only the first group is needed to sign in and create bills; each other group turns on one feature.

| Feature | Variables |
| --- | --- |
| Core | `MONGODB_URI`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL` (`http://localhost:3000` locally) |
| Images | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Receipt OCR | `TYPHOON_API_KEY`; optional `TYPHOON_BASE_URL`, `TYPHOON_OCR_MODEL`, `TYPHOON_TEXT_MODEL` |
| Slip checks | `SLIPOK_API_KEY`, `SLIPOK_BRANCH_ID` |
| LINE | `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`, `LINE_LINK_CODE_SALT` |
| Links in messages | `PUBLIC_APP_URL` (the app's public address) |
| Invite links | `INVITE_TOKEN_SECRET` (falls back to `NEXTAUTH_SECRET`) |
| Daily cron | `CRON_SECRET` (Vercel runs `/api/cron/daily-unpaid-summary` every day at 09:00 UTC) |
| Password-reset email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |

Without SMTP, the password-reset link is printed in the server log instead of being emailed.

## Commands

| What | Command |
| --- | --- |
| Dev server | `npm run dev` |
| Lint | `npm run lint` |
| Typecheck | `npm run typecheck` |
| Unit tests | `npm test` |
| Full check (lint, typecheck, tests, build) | `npm run ci:local` |

## Guests and LINE

- Guests reach a bill only through its guest access link, and can only pay their own share.
- Guests cannot link a LINE account; linking, status checks and unlinking are for registered users only.

## Contributing

This is a personal project. Issues and pull requests are limited to collaborators, but you are welcome to read the code.
