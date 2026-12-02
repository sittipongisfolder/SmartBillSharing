import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES,
  bodyTooLarge,
  checkImageUpload,
  escapeRegex,
  isAcceptablePassword,
  isObjectIdString,
  ownCloudinaryUrl,
} from "@/lib/validation";

describe("isObjectIdString", () => {
  it("accepts a 24-character hex id only", () => {
    expect(isObjectIdString("507f1f77bcf86cd799439011")).toBe(true);
    expect(isObjectIdString("507f1f77bcf86cd79943901")).toBe(false);
    expect(isObjectIdString("abcdefghijkl")).toBe(false); // 12 bytes: Mongoose would take it
    expect(isObjectIdString("")).toBe(false);
    expect(isObjectIdString({ $ne: "" })).toBe(false);
    expect(isObjectIdString(undefined)).toBe(false);
  });
});

describe("escapeRegex", () => {
  it("makes typed text match itself and nothing else", () => {
    const pattern = new RegExp(escapeRegex("a.b*(c)+[d]"));
    expect(pattern.test("a.b*(c)+[d]")).toBe(true);
    expect(pattern.test("aXbbbc")).toBe(false);
    expect(new RegExp(escapeRegex(".*")).test("anything")).toBe(false);
  });
});

describe("isAcceptablePassword", () => {
  it("needs eight characters with a letter and a digit", () => {
    expect(isAcceptablePassword("abcd1234")).toBe(true);
    expect(isAcceptablePassword("รหัสผ่าน12")).toBe(true);
    expect(isAcceptablePassword("abc1234")).toBe(false);
    expect(isAcceptablePassword("abcdefgh")).toBe(false);
    expect(isAcceptablePassword("12345678")).toBe(false);
  });

  it("refuses a non-string and a password bcrypt would cut", () => {
    expect(isAcceptablePassword(undefined)).toBe(false);
    expect(isAcceptablePassword({ $ne: "" })).toBe(false);
    expect(isAcceptablePassword(`a1${"x".repeat(71)}`)).toBe(false);
  });
});

describe("checkImageUpload", () => {
  it("accepts a picture within the size limit", () => {
    expect(checkImageUpload({ type: "image/jpeg", size: 1024 })).toEqual({ ok: true });
    expect(checkImageUpload({ type: "IMAGE/PNG", size: MAX_IMAGE_BYTES })).toEqual({ ok: true });
  });

  it("refuses a missing file, another type, an empty file and one that is too large", () => {
    expect(checkImageUpload(null).ok).toBe(false);
    expect(checkImageUpload({ type: "application/pdf", size: 10 }).ok).toBe(false);
    expect(checkImageUpload({ type: "image/svg+xml", size: 10 }).ok).toBe(false);
    expect(checkImageUpload({ type: "image/png", size: 0 }).ok).toBe(false);
    expect(checkImageUpload({ type: "image/png", size: MAX_IMAGE_BYTES + 1 }).ok).toBe(false);
  });
});

describe("bodyTooLarge", () => {
  it("is true only for a declared length well above the image limit", () => {
    expect(bodyTooLarge(String(MAX_IMAGE_BYTES))).toBe(false);
    expect(bodyTooLarge(String(MAX_IMAGE_BYTES * 2))).toBe(true);
    expect(bodyTooLarge(null)).toBe(false);
    expect(bodyTooLarge("abc")).toBe(false);
  });
});

describe("ownCloudinaryUrl", () => {
  it("keeps a picture in this app's own cloud", () => {
    const url = "https://res.cloudinary.com/mycloud/image/upload/v1/smart-bill/receipts/a.jpg";
    expect(ownCloudinaryUrl(url, "mycloud")).toBe(url);
  });

  it("drops another host, another cloud, plain http and anything that is not an address", () => {
    expect(ownCloudinaryUrl("https://evil.example/a.jpg", "mycloud")).toBe("");
    expect(ownCloudinaryUrl("https://res.cloudinary.com/other/image/upload/a.jpg", "mycloud")).toBe("");
    expect(ownCloudinaryUrl("http://res.cloudinary.com/mycloud/image/upload/a.jpg", "mycloud")).toBe("");
    expect(ownCloudinaryUrl("https://res.cloudinary.com.evil.example/mycloud/a.jpg", "mycloud")).toBe("");
    expect(ownCloudinaryUrl("not a url", "mycloud")).toBe("");
    expect(ownCloudinaryUrl(undefined, "mycloud")).toBe("");
  });
});
