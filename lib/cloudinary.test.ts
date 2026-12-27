import { beforeEach, describe, expect, it, vi } from "vitest";

// The Cloudinary client is a mock: no call leaves the machine.
const { destroy } = vi.hoisted(() => {
  process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
  return { destroy: vi.fn() };
});
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy } } }));

import { deleteByPublicId, destroyPicture, publicIdFromUrl } from "@/lib/cloudinary";

beforeEach(() => {
  destroy.mockReset();
});

describe("destroyPicture", () => {
  it("removes the picture and the copies held for delivery", async () => {
    destroy.mockResolvedValue({ result: "ok" });
    await expect(destroyPicture("smart-bill/receipts/r1")).resolves.toBeUndefined();
    expect(destroy.mock.calls).toEqual([["smart-bill/receipts/r1", { resource_type: "image", invalidate: true }]]);
  });

  it("takes a picture that is already gone as removed", async () => {
    destroy.mockResolvedValue({ result: "not found" });
    await expect(destroyPicture("gone")).resolves.toBeUndefined();
  });

  it.each([
    ["the call is refused", () => destroy.mockRejectedValue({ message: "Rate Limit Exceeded", http_code: 420 })],
    ["the answer is not a removal", () => destroy.mockResolvedValue({ result: "error" })],
    ["the answer is empty", () => destroy.mockResolvedValue(undefined)],
    [
      "the client has no key and throws at once",
      () =>
        destroy.mockImplementation(() => {
          throw new Error("Must supply api_key");
        }),
    ],
  ])("throws when %s", async (_name, arrange) => {
    arrange();
    await expect(destroyPicture("p")).rejects.toBeTruthy();
  });

  it("leaves deleteByPublicId as it was: a failure there stays silent", async () => {
    destroy.mockRejectedValue(new Error("down"));
    await expect(deleteByPublicId("p")).resolves.toBeUndefined();
    expect(destroy.mock.calls).toEqual([["p", { resource_type: "image" }]]);
  });
});

describe("publicIdFromUrl", () => {
  const base = "https://res.cloudinary.com/test-cloud/image/upload";
  it.each([
    [`${base}/v1700000000/smartbill/slips/b1/b1_user_u1_REF9.jpg`, "smartbill/slips/b1/b1_user_u1_REF9"],
    [`${base}/v1/smart-bill/receipts/abc.def.png`, "smart-bill/receipts/abc.def"],
    [`${base}/v1/smart-bill/a%20b.webp`, "smart-bill/a b"],
  ])("reads the id an upload address holds: %s", (url, id) => {
    expect(publicIdFromUrl(url)).toBe(id);
  });

  it.each([
    ["another cloud", "https://res.cloudinary.com/other-cloud/image/upload/v1/a.jpg"],
    ["another site", "https://example.com/test-cloud/image/upload/v1/a.jpg"],
    ["a changed picture, not the upload", `${base}/w_200,c_fill/v1/a.jpg`],
    ["no version", `${base}/a.jpg`],
    ["a broken escape", `${base}/v1/a%ZZ.jpg`],
    ["plain text", "slip.jpg"],
    ["nothing", ""],
    ["not text", undefined],
  ])("gives nothing for %s", (_name, url) => {
    expect(publicIdFromUrl(url)).toBe("");
  });
});
