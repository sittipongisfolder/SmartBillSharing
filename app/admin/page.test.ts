import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AdminOverviewPage from "@/app/admin/page";

// #36: the services do not wait for the overview's figures. The first render is
// the one in which nothing has been read yet; a failed read is in the try-out.
describe("the admin overview before its figures are read", () => {
  it("already has the heading, the empty status box for the banner, and the panel", () => {
    const html = renderToStaticMarkup(createElement(AdminOverviewPage));
    expect(html).toMatch(/<h1[^>]*>ภาพรวม<\/h1><div role="status"[^>]*><\/div>/);
    expect(html).toContain("บริการภายนอก");
  });
});
