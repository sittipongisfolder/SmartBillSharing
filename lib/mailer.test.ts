import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { createTransport, send } = vi.hoisted(() => ({ createTransport: vi.fn(), send: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport } }));

import { sendAddressAlreadyRegisteredEmail, sendEmailConfirmEmail, sendPasswordResetEmail, sendRegistrationConfirmEmail } from "@/lib/mailer";

beforeEach(() => {
  createTransport.mockReset().mockReturnValue({ sendMail: send });
  send.mockReset().mockResolvedValue({});
  for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) vi.stubEnv(key, "test");
});
afterEach(() => vi.unstubAllEnvs());

// An old account may hold such an address: as text it is a list, and the mail goes to the second one.
const to = "a,victim@example.com";
const mails = {
  reset: () => sendPasswordResetEmail({ to, name: "Ann", resetUrl: "https://x.example/r" }),
  confirm: () => sendRegistrationConfirmEmail({ to, name: "Ann", bankAccountNumber: "1234567890", confirmUrl: "https://x.example/v" }),
  "old account's": () => sendEmailConfirmEmail({ to, confirmUrl: "https://x.example/v" }),
  "taken address's": () => sendAddressAlreadyRegisteredEmail({ to }),
};

it.each(Object.entries(mails))("the %s mail hands over one address, never text to be read as a list", async (_name, mail) => {
  await mail();
  expect(send.mock.lastCall![0].to).toEqual({ name: "", address: to });
});

it.each(Object.entries(mails))("the %s mail gives up on a mail server that does not answer", async (_name, mail) => {
  await mail();
  expect(createTransport.mock.lastCall![0]).toMatchObject({ connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
});
