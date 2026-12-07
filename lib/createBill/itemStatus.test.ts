import { describe, expect, it } from "vitest";
import { itemStatus } from "./itemStatus";
import { four, item } from "./testData";

describe("the line under an item by item", () => {
  it("names the one person who had it", () => {
    expect(itemStatus(item("i1", "ข้าวผัด", "2", "80", ["l-nok"]), four, "l-ploy")).toEqual({ tone: "ok", text: "ของ นก" });
  });

  it("says how many share it and what each pays", () => {
    const all = item("i2", "ต้มยำ", "4", "55", ["l-ploy", "l-nok", "l-mint", "l-beam"]);
    expect(itemStatus(all, four, "l-ploy")).toEqual({ tone: "ok", text: "หารกัน 4 คน คนละ 55.00" });
  });

  it("warns that an item nobody had counts as the owner's", () => {
    expect(itemStatus(item("i4", "ปลาทอด", "1", "60", []), four, "l-ploy")).toEqual({
      tone: "wait",
      text: "ยังไม่ได้เลือกคน: นับเป็นของ พลอย",
    });
  });

  it("shows no status on a row with no name, which is not saved or counted", () => {
    expect(itemStatus(item("i5", "  ", "1", "", []), four, "l-ploy")).toBeNull();
  });

  it("treats a pick of someone no longer on the bill as nobody", () => {
    expect(itemStatus(item("i4", "ปลาทอด", "1", "60", ["l-gone"]), four, "l-ploy")?.tone).toBe("wait");
  });
});
