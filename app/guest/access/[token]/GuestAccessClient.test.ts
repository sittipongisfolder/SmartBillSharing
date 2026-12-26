import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import GuestAccessClient from "./GuestAccessClient";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/ui/Feedback", () => ({ useFeedback: () => ({ toast: { ok: () => {}, error: () => {} } }) }));

const page = (props: Partial<Parameters<typeof GuestAccessClient>[0]>) =>
  renderToStaticMarkup(createElement(GuestAccessClient, { rawToken: "t", billStage: "active", paid: false, share: 0, ...props }));

const PAY = "จ่ายส่วนของฉัน";
const NOTHING = "คุณไม่มียอดที่ต้องจ่ายในบิลนี้";

// Issue #71: a Guest with a 0.00 share on an open bill has nothing to pay.
describe("what a Guest can do on the bill's page", () => {
  it("offers no payment for a share of 0.00 and says nothing is owed", () => {
    const html = page({ share: 0 });
    expect(html).not.toContain(PAY);
    expect(html).not.toContain("/pay");
    expect(html).toContain(NOTHING);
  });

  it("offers the payment for an amount owed", () => {
    const html = page({ share: 0.01 });
    expect(html).toContain(PAY);
    expect(html).not.toContain(NOTHING);
  });

  it("still thanks a Guest who paid, and still asks a Guest on a draft to wait", () => {
    expect(page({ paid: true, share: 120 })).toContain("คุณจ่ายบิลนี้แล้ว");
    expect(page({ paid: true, share: 0 })).toContain("คุณจ่ายบิลนี้แล้ว");
    const draft = page({ billStage: "draft", share: 0 });
    expect(draft).toContain("รอเจ้าของบิลแบ่งยอด");
    expect(draft).not.toContain(NOTHING);
  });
});
