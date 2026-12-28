import { describe, expect, it } from "vitest";
import { whoseTurn, type GroupBill } from "@/lib/lunch/turn";

const DAY = 86_400_000;
const bill = (ownerId: string, userIds: string[], day: number): GroupBill => ({ ownerId, userIds, at: day * DAY });
const ABC = ["a", "b", "c"];

describe("whose turn it is to pay", () => {
  it("is the one who paid for the fewest bills of exactly this group", () => {
    const turn = whoseTurn(ABC, [bill("a", ABC, 1), bill("a", ABC, 2), bill("b", ABC, 3), bill("c", ["c", "b", "a"], 4), bill("c", ABC, 5)]);
    expect(turn).toEqual({
      turn: ["b"],
      bills: 5,
      people: [
        { userId: "a", paid: 2, lastAt: new Date(2 * DAY).toISOString() },
        { userId: "b", paid: 1, lastAt: new Date(3 * DAY).toISOString() },
        { userId: "c", paid: 2, lastAt: new Date(5 * DAY).toISOString() },
      ],
    });
  });

  it("goes, when level, to the one who paid longest ago; never paid is longest ago", () => {
    expect(whoseTurn(ABC, [bill("a", ABC, 1), bill("b", ABC, 2), bill("c", ABC, 3)])!.turn).toEqual(["a"]);
    expect(whoseTurn(ABC, [bill("a", ABC, 9), bill("b", ABC, 2), bill("c", ABC, 3)])!.turn).toEqual(["b"]);
    expect(whoseTurn(["a", "b"], [bill("a", ["a", "b"], 1)])).toMatchObject({ turn: ["b"], people: [{ paid: 1 }, { paid: 0, lastAt: null }] });
  });

  it("names everyone who is level in every way", () => {
    expect(whoseTurn(ABC, [bill("a", ABC, 1)])!.turn).toEqual(["b", "c"]);
    expect(whoseTurn(ABC, [bill("a", ABC, 1), bill("b", ABC, 1), bill("c", ABC, 1)])!.turn).toEqual(ABC);
  });

  it("counts no bill of a larger or smaller group, nor one paid by somebody outside", () => {
    const others = [bill("a", ["a", "b"], 1), bill("a", [...ABC, "d"], 2), bill("d", ABC, 3), bill("a", ["a", "b", "d"], 4)];
    expect(whoseTurn(ABC, others)).toBeNull();
    expect(whoseTurn(ABC, [...others, bill("c", ABC, 5)])).toMatchObject({ turn: ["a", "b"], bills: 1 });
  });

  it("says nothing for one person, and counts a person named twice once", () => {
    expect(whoseTurn(["a"], [bill("a", ["a"], 1)])).toBeNull();
    expect(whoseTurn(["a", "a"], [bill("a", ["a"], 1)])).toBeNull();
    expect(whoseTurn(["a", "b", "a"], [bill("a", ["a", "b", "b"], 1)])!.turn).toEqual(["b"]);
  });
});
