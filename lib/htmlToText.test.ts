import { describe, expect, it } from "vitest";
import { htmlToText } from "@/lib/htmlToText";

describe("htmlToText", () => {
  it("decodes an entity exactly once", () => {
    expect(htmlToText("a &amp;lt; b")).toBe("a &lt; b");
    expect(htmlToText("&amp;amp;")).toBe("&amp;");
  });

  it("leaves no tag behind when tags are nested inside each other", () => {
    const out = htmlToText("<scr<script>ipt>alert(1)</scr</script>ipt>");
    expect(out).not.toMatch(/<\s*\/?\s*script/i);
    expect(out).not.toContain("<");
  });

  it("keeps row and cell breaks", () => {
    expect(htmlToText("<tr><td>Milk</td><td>20</td></tr><tr><td>Egg</td><td>5</td></tr>")).toBe(
      "Milk\t20\nEgg\t5",
    );
    expect(htmlToText("a<br/>b")).toBe("a\nb");
  });

  it("turns nbsp, lt and gt into text", () => {
    expect(htmlToText("1&nbsp;x &lt;b&gt;")).toBe("1 x <b>");
  });

  it("returns an empty input unchanged", () => {
    expect(htmlToText("")).toBe("");
  });
});
