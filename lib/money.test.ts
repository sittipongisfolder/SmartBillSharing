import { describe, expect, it } from "vitest";
import {
  moneyInSatang,
  absSatang,
  addSatang,
  allocateByWeights,
  capSatang,
  clampPercent,
  formatAmount,
  formatBaht,
  multiplySatang,
  nearestBahtSatang,
  normalizeMoneyText,
  parseMoney,
  percentOfSatang,
  percentPartOfSatang,
  proRataSatang,
  sharesMatchTotal,
  splitByItems,
  editedEqualShares, splitEqually,
  splitWithinCaps,
  subtractSatang,
  toSatang,
} from "@/lib/money";

// Expected shares are worked out by hand in satang, not taken from the code.
const sumSatang = (shares: number[]) => shares.reduce((s, v) => s + Math.round(v * 100), 0);

describe("splitEqually", () => {
  it("splits an even total into equal shares", () => {
    expect(splitEqually(300, 3)).toEqual([100, 100, 100]);
  });

  it("gives the leftover satang to the first people: 100.00 / 3", () => {
    // 10000 satang / 3 = 3333 each, 1 left over
    expect(splitEqually(100, 3)).toEqual([33.34, 33.33, 33.33]);
  });

  it("does not overshoot when the share rounds up: 10.00 / 6", () => {
    // 1000 satang / 6 = 166 each, 4 left over. Rounding 1.666… up to 1.67 for
    // everyone would charge 10.02.
    const shares = splitEqually(10, 6);
    expect(shares).toEqual([1.67, 1.67, 1.67, 1.67, 1.66, 1.66]);
    expect(sumSatang(shares)).toBe(1000);
  });

  it("does not overshoot 200.00 / 3", () => {
    // 20000 / 3 = 6666 each, 2 left over
    const shares = splitEqually(200, 3);
    expect(shares).toEqual([66.67, 66.67, 66.66]);
    expect(sumSatang(shares)).toBe(20000);
  });

  it("handles a total smaller than one satang each: 0.05 / 10", () => {
    const shares = splitEqually(0.05, 10);
    expect(shares).toEqual([0.01, 0.01, 0.01, 0.01, 0.01, 0, 0, 0, 0, 0]);
    expect(sumSatang(shares)).toBe(5);
  });

  it("always sums to the total", () => {
    for (const total of [0.01, 1, 99.99, 1177, 12345.67, 999999.99]) {
      for (const count of [1, 2, 3, 7, 13]) {
        expect(sumSatang(splitEqually(total, count))).toBe(Math.round(total * 100));
      }
    }
  });

  it("returns no shares for nobody, and zeros for no money", () => {
    expect(splitEqually(100, 0)).toEqual([]);
    expect(splitEqually(100, -2)).toEqual([]);
    expect(splitEqually(0, 2)).toEqual([0, 0]);
    expect(splitEqually(-50, 2)).toEqual([0, 0]);
    expect(splitEqually(Number.NaN, 2)).toEqual([0, 0]);
  });
});

describe("toSatang", () => {
  it("rounds to the nearest satang without floating-point drift", () => {
    expect(toSatang(0.1 + 0.2)).toBe(30);
    expect(toSatang(1.005)).toBe(100);
    expect(toSatang(19.99)).toBe(1999);
  });
});

describe("formatting", () => {
  it("shows two decimals and thousands separators", () => {
    expect(formatAmount(1234.5)).toBe("1,234.50");
    expect(formatAmount(0)).toBe("0.00");
    expect(formatAmount(-12.5)).toBe("-12.50");
    expect(formatBaht(1000000)).toBe("฿1,000,000.00");
  });

  it("shows 0.00 for a value that is not a number", () => {
    expect(formatAmount(Number.NaN)).toBe("0.00");
  });
});


describe("allocateByWeights", () => {
  it("gives 50 / 30 / 20 percent of 200", () => {
    expect(allocateByWeights(200, [50, 30, 20])).toEqual([100, 60, 40]);
  });

  it("hands the left-over satang to the largest fraction first, earlier rows on a tie", () => {
    // 100.00 / 3 = 33.333...: one satang is left, the first row takes it.
    expect(allocateByWeights(100, [1, 1, 1])).toEqual([33.34, 33.33, 33.33]);
    // 100.01 at 50/30/20 = 50.005, 30.003, 20.002: the 0.5 satang fraction wins.
    expect(allocateByWeights(100.01, [50, 30, 20])).toEqual([50.01, 30, 20]);
  });

  it("gives nothing to a weight of zero", () => {
    expect(allocateByWeights(10, [0, 1, 0])).toEqual([0, 10, 0]);
  });

  it("gives everyone zero when no weight is positive", () => {
    expect(allocateByWeights(10, [0, 0])).toEqual([0, 0]);
    expect(allocateByWeights(10, [])).toEqual([]);
  });

  it("always sums to the total", () => {
    for (const total of [0.01, 1, 99.99, 1234.57]) {
      expect(sumSatang(allocateByWeights(total, [7, 13, 29, 51]))).toBe(Math.round(total * 100));
    }
  });
});

describe("splitByItems", () => {
  const people = ["owner", "ann", "bob"];

  it("divides each item between the people picked for it", () => {
    const { shares, unassigned } = splitByItems({
      total: 300,
      items: [
        { price: 100, assignedKeys: ["ann"] },
        { price: 200, assignedKeys: ["owner", "bob"] },
      ],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(shares).toEqual({ owner: 100, ann: 100, bob: 100 });
    expect(unassigned).toBe(0);
  });

  it("spreads a service charge in proportion to each person's items", () => {
    // Items 100 + 200, total 330: 10% on top of each.
    const { shares } = splitByItems({
      total: 330,
      items: [
        { price: 100, assignedKeys: ["ann"] },
        { price: 200, assignedKeys: ["bob"] },
      ],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(shares).toEqual({ owner: 0, ann: 110, bob: 220 });
  });

  it("puts an item nobody was picked for on the owner, not on the last person", () => {
    const { shares, unassigned } = splitByItems({
      total: 300,
      items: [
        { price: 100, assignedKeys: ["ann"] },
        { price: 200, assignedKeys: [] },
      ],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(shares).toEqual({ owner: 200, ann: 100, bob: 0 });
    expect(unassigned).toBe(200);
  });

  it("spreads a discount in proportion too", () => {
    // Items 100 + 300, total 360: everyone pays 90%.
    const { shares } = splitByItems({
      total: 360,
      items: [
        { price: 100, assignedKeys: ["ann"] },
        { price: 300, assignedKeys: ["bob"] },
      ],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(shares).toEqual({ owner: 0, ann: 90, bob: 270 });
  });

  it("always sums to the total, with odd satang", () => {
    const { shares } = splitByItems({
      total: 99.99,
      items: [
        { price: 33.35, assignedKeys: ["owner", "ann", "bob"] },
        { price: 80, assignedKeys: ["ann", "bob"] },
      ],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(sumSatang(Object.values(shares))).toBe(9999);
  });

  it("gives the whole total to the owner when nobody has an item", () => {
    const { shares } = splitByItems({
      total: 50,
      items: [],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(shares).toEqual({ owner: 50, ann: 0, bob: 0 });
  });

  it("ignores a key that is not on the bill", () => {
    const { shares } = splitByItems({
      total: 100,
      items: [{ price: 100, assignedKeys: ["ann", "stranger"] }],
      participantKeys: people,
      ownerKey: "owner",
    });
    expect(shares).toEqual({ owner: 0, ann: 100, bob: 0 });
  });
});

describe("sharesMatchTotal", () => {
  it("accepts shares that add up exactly", () => {
    expect(sharesMatchTotal([33.34, 33.33, 33.33], 100)).toBe(true);
    expect(sharesMatchTotal([0.1, 0.2], 0.3)).toBe(true);
  });

  it("refuses a sum that is off by a satang, a negative, a non-number or a third decimal", () => {
    expect(sharesMatchTotal([33.33, 33.33, 33.33], 100)).toBe(false);
    expect(sharesMatchTotal([150, -50], 100)).toBe(false);
    expect(sharesMatchTotal([100, "abc"], 100)).toBe(false);
    expect(sharesMatchTotal([99.995, 0.005], 100)).toBe(false);
  });
});

describe("parseMoney", () => {
  it("keeps two decimals and the sign, gives NaN for text and 0 for nothing", () => {
    expect(parseMoney("1,234.505")).toBe(1234.51);
    expect(parseMoney(-50)).toBe(-50);
    expect(Number.isNaN(parseMoney("abc"))).toBe(true);
    expect(Number.isNaN(parseMoney(undefined))).toBe(false);
  });
});

describe("normalizeMoneyText", () => {
  it("keeps what a person types key by key", () => {
    // The partial values a field holds while 12.5 is typed.
    expect(["1", "12", "12.", "12.5"].map(normalizeMoneyText)).toEqual(["1", "12", "12.", "12.5"]);
  });
  it("drops a minus sign, a third decimal, a second point and letters", () => {
    expect(normalizeMoneyText("-50")).toBe("50");
    expect(normalizeMoneyText("12.345")).toBe("12.34");
    expect(normalizeMoneyText("1.2.3")).toBe("1.23");
    expect(normalizeMoneyText("฿1a2")).toBe("12");
    expect(normalizeMoneyText(".5")).toBe("0.5");
    expect(normalizeMoneyText("12345678")).toBe("123456");
  });
});

describe("satang helpers (ticket #49)", () => {
  it("addSatang adds whole satang, and nothing adds to 0", () => {
    expect(addSatang(1050, 25, 5)).toBe(1080);
    expect(addSatang()).toBe(0);
  });

  it("subtractSatang may go below zero (a discount)", () => {
    expect(subtractSatang(5000, 1250)).toBe(3750);
    expect(subtractSatang(1000, 1500)).toBe(-500);
  });

  it("multiplySatang is a unit price times a quantity", () => {
    expect(multiplySatang(4995, 3)).toBe(14985);
    expect(multiplySatang(4995, 0)).toBe(0);
  });

  it("capSatang never goes above the cap", () => {
    expect(capSatang(150, 100)).toBe(100);
    expect(capSatang(50, 100)).toBe(50);
  });

  it("absSatang drops the sign", () => {
    expect(absSatang(-7)).toBe(7);
    expect(absSatang(7)).toBe(7);
  });

  it("percentOfSatang gives a share of a total to two decimals; 0 when the total is 0", () => {
    expect(percentOfSatang(1000, 3000)).toBe(33.33);
    expect(percentOfSatang(2500, 10000)).toBe(25);
    expect(percentOfSatang(500, 0)).toBe(0);
  });

  it("clampPercent keeps a percent between 0 and 100", () => {
    expect(clampPercent(-5)).toBe(0);
    expect(clampPercent(130)).toBe(100);
    expect(clampPercent(42.5)).toBe(42.5);
  });

  it("percentPartOfSatang takes a percent of an amount, half a satang rounded up", () => {
    expect(percentPartOfSatang(99000, 7)).toBe(6930);
    expect(percentPartOfSatang(1050, 7)).toBe(74); // 73.5
    expect(percentPartOfSatang(1000, 7.35)).toBe(74); // 73.5, and 7.35 has no exact float
    expect(percentPartOfSatang(1000, 7.34)).toBe(73); // 73.4
    expect(percentPartOfSatang(1000, 0)).toBe(0);
  });

  it("nearestBahtSatang rounds to whole baht, half a baht up", () => {
    expect([33112, 22519, 150, 149, 49, 0].map(nearestBahtSatang)).toEqual([33100, 22500, 200, 100, 0, 0]);
  });

  it("splitWithinCaps splits as allocateByWeights while nobody reaches their cap", () => {
    expect(splitWithinCaps(10000, [1, 1, 1], [9999, 9999, 9999])).toEqual([3334, 3333, 3333]);
    expect(splitWithinCaps(100, [1, 2, 0], [100, 100, 100])).toEqual([33, 67, 0]);
  });

  it("splitWithinCaps passes what a person cannot carry to the next in line, never to a weight of zero", () => {
    // 35.00 over three: 1166 each and two spare; the second has no room for one
    expect(splitWithinCaps(3500, [1, 1, 1], [11168, 1166, 11166])).toEqual([1167, 1166, 1167]);
    // 1 each, but two people have nothing
    expect(splitWithinCaps(3, [1, 1, 1], [10, 0, 0])).toEqual([3, 0, 0]);
    expect(splitWithinCaps(3, [1, 1, 0], [10, 0, 10])).toEqual([3, 0, 0]);
  });

  it("splitWithinCaps keeps the sum when the caps are too small, going over them", () => {
    expect(splitWithinCaps(5, [1, 1], [1, 1])).toEqual([3, 2]);
    expect(splitWithinCaps(5, [0, 0], [9, 9])).toEqual([0, 0]);
  });

  it("proRataSatang is the unrounded part of a weight", () => {
    expect(proRataSatang(100, 1, [1, 1, 2])).toBe(25);
    expect(proRataSatang(-3, 1, [1, 1])).toBe(-1.5);
  });
});

describe("moneyInSatang", () => {
  it("keeps the sign and refuses anything that is not money to the satang", () => {
    expect([331.12, -33.34, 0, 999_999.99].map(moneyInSatang)).toEqual([33112, -3334, 0, 99_999_999]);
    for (const bad of [1.005, "10", null, undefined, NaN, Infinity]) expect(moneyInSatang(bad), String(bad)).toBeNaN();
  });
});

describe("the shares of an equal bill that is edited", () => {
  const people = [{ userId: "a", amount: 33.33 }, { userId: "b", amount: 33.33 }, { userId: "c", amount: 33.35 }];
  const stored = { total: 100.01, people };

  it("keeps the stored ones for the same total and the same people", () => {
    expect(editedEqualShares(100.01, ["a", "b", "c"], stored)).toEqual([33.33, 33.33, 33.35]);
  });

  it.each<[string, number, string[], typeof stored | null]>([
    ["another total", 100.02, ["a", "b", "c"], stored],
    ["another order", 100.01, ["b", "a", "c"], stored],
    ["someone else", 100.01, ["a", "b", "d"], stored],
    ["one fewer", 100.01, ["a", "b"], stored],
    ["one more", 100.01, ["a", "b", "c", "d"], stored],
    ["stored shares that do not add up", 100.01, ["a", "b", "c"], { total: 100.01, people: [{ userId: "a", amount: 50 }, ...people.slice(1)] }],
    ["a bill that was split another way", 100.01, ["a", "b", "c"], null],
  ])("splits anew for %s", (_name, total, ids, from) => {
    expect(editedEqualShares(total, ids, from)).toEqual(splitEqually(total, ids.length));
  });
});
