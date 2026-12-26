import { expect, it } from "vitest";
import nextConfig from "@/next.config";

it("the page of the mailed link never passes its address, which holds the token, on as a referrer", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  expect(rules).toContainEqual({ source: "/verify-email", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] });
});
