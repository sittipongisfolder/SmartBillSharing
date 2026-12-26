import { describe, expect, it } from "vitest";
import nodemailer from "nodemailer";
import { isEmailAddress } from "@/lib/emailAddress";

/** Where nodemailer would send mail to this text. Its JSON transport sends nothing. */
async function mailedTo(address: string): Promise<string[]> {
  const info = await nodemailer.createTransport({ jsonTransport: true }).sendMail({ from: "f@example.com", to: address, text: "x" });
  return info.envelope.to as string[];
}

describe("isEmailAddress", () => {
  // Each of these is stored as one text and mailed to another address: victim@example.com, or its domain.
  it.each([
    "victim@example.com,x.y",
    "a,victim@example.com",
    "b;victim@example.com",
    "<victim@example.com>.x",
    "q<victim@example.com>",
    "(c)victim@example.com",
    '"victim@example.com',
    "vic\u0001tim@example.com",
    "victim@mail.example\u3002com",
    "victim@mail.example\uff0ecom",
    "victim@mail.example\uff61com",
    "victim@\uff45xample.com",
    "victim@exam\u200bple.com",
    "victim@exam\u00adple.com",
  ])("refuses %j, which is mailed to another address", async (address) => {
    expect(await mailedTo(address)).not.toEqual([address]);
    expect(isEmailAddress(address)).toBe(false);
  });

  // The same mailbox under a second text: it would count as another address.
  it.each(["victim@example.com.", "victim@example..com", "ann@xn--o3cw4h.xn--o3cw4h", "ann@mail.XN--O3CW4H"])("refuses the other spelling %s", (text) => {
    expect(isEmailAddress(text)).toBe(false);
  });

  it.each(["[victim@example.com", "victim]@example.com", "a\\b@example.com", "a:victim@example.com", "a>b@example.com", "a)b@example.com", "a\u007fb@example.com",
    "", "ann", "ann@example", "ann@@example.com", "ann b@example.com"])("refuses %j", (address) => {
    expect(isEmailAddress(address)).toBe(false);
  });

  it.each(["ann@example.com", "ann.b+bills_1-x@mail.example.co.th", "o'neil@example.com", "ส้ม@example.com"])("accepts %j, which is mailed as it is", async (address) => {
    expect(isEmailAddress(address)).toBe(true);
    expect(await mailedTo(address)).toEqual([address]);
  });

  it("accepts a domain in Thai", () => {
    expect(isEmailAddress("ann@ไทย.ไทย")).toBe(true);
  });
});
