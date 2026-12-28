import { describe, expect, it } from "vitest";
import mongoose from "mongoose";
import { buildUserExport, type UserExportRows } from "@/lib/userExport";

const oid = () => new mongoose.Types.ObjectId();
const at = (day: number) => new Date(Date.UTC(2026, 10, day, 3, 0, 0));
const iso = (day: number) => `2026-11-${String(day).padStart(2, "0")}T03:00:00.000Z`;

const ME = oid();
const BOB = oid();
const EVE = oid();
const ADMIN = oid();
const me = String(ME);

/** The smallest account: every list empty. */
function rows(over: Partial<UserExportRows> = {}): UserExportRows {
  return {
    user: { _id: ME, name: "Ann", email: "ann@example.com" },
    settings: null,
    relations: [],
    created: [],
    joined: [],
    notices: [],
    trips: [],
    places: [],
    auditRows: [],
    names: new Map([
      [String(BOB), "Bob"],
      [String(EVE), "Eve"],
    ]),
    ...over,
  };
}

/** Rows as stored: they also hold fields the builder never reads. */
const stored = (rows: object[]) => rows as UserExportRows["created"];

const build = (over: Partial<UserExportRows> = {}) => buildUserExport(rows(over), at(30));
const text = (over: Partial<UserExportRows> = {}) => JSON.stringify(build(over));

describe("buildUserExport: the account", () => {
  it("holds the person's own details in full", () => {
    const { account, exportedAt } = build({
      user: {
        _id: ME,
        name: "Ann",
        email: "ann@example.com",
        role: "user",
        createdAt: at(1),
        updatedAt: at(2),
        disabledAt: at(3),
        passwordChangedAt: at(4),
        bank: "KBANK",
        bankAccountNumber: "1234567890",
        bankAccountName: "Somchai Jaidee",
        promptPayPhone: "0812345678",
        line: { userId: "U-line", linkedAt: at(5) },
        lineNotifyEnabled: true,
      },
      settings: { dailySummaryEnabled: false, dailySummaryHour: 16, enabledTypes: ["BILL_CLOSED"] },
    });
    expect(exportedAt).toBe(iso(30));
    expect(account).toEqual({
      id: me,
      name: "Ann",
      email: "ann@example.com",
      role: "user",
      createdAt: iso(1),
      updatedAt: iso(2),
      suspended: true,
      suspendedAt: iso(3),
      passwordChangedAt: iso(4),
      bank: "KBANK",
      bankAccountNumber: "1234567890",
      bankAccountName: "Somchai Jaidee",
      promptPayPhone: "0812345678",
      line: { linked: true, linkedAt: iso(5) },
      notificationSettings: { line: true, reminders: null, dailySummary: false, dailySummaryHour: 16, enabledTypes: ["BILL_CLOSED"] },
    });
  });

  it("reads the oldest account shape: no role, dates, bank, LINE or settings", () => {
    expect(build().account).toEqual({
      id: me,
      name: "Ann",
      email: "ann@example.com",
      role: "user",
      createdAt: null,
      updatedAt: null,
      suspended: false,
      suspendedAt: null,
      passwordChangedAt: null,
      bank: "",
      bankAccountNumber: "",
      bankAccountName: "",
      promptPayPhone: "",
      line: { linked: false, linkedAt: null },
      notificationSettings: { line: false, reminders: null, dailySummary: null, dailySummaryHour: null, enabledTypes: null },
    });
  });

  it("says LINE is not linked after an unlink, which stores nulls", () => {
    const { account } = build({ user: { _id: ME, name: "Ann", email: "ann@example.com", line: { userId: null, linkedAt: null } } });
    expect(account.line).toEqual({ linked: false, linkedAt: null });
  });

  it("copies named fields only: secrets and unknown fields of the row stay out", () => {
    const secrets = {
      password: "SECRET-password-hash",
      resetPasswordToken: "SECRET-reset-token",
      resetPasswordExpiresAt: new Date("2001-01-01T00:00:00.000Z"),
      passwordChangeKeyHash: "SECRET-change-key",
      sessionsRevokedAt: new Date("2002-02-02T00:00:00.000Z"),
      line: { userId: "SECRET-line-user-id", linkedAt: at(5) },
      addedNextYear: "SECRET-unknown-field",
    };
    const out = text({ user: { _id: ME, name: "Ann", email: "ann@example.com", ...secrets } as UserExportRows["user"] });
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("2001-01-01");
    expect(out).not.toContain("2002-02-02");
  });
});

describe("buildUserExport: friends", () => {
  it("names the other side of each relation, whoever asked, with its status and dates", () => {
    const { friends } = build({
      relations: [
        { requesterId: ME, addresseeId: BOB, status: "accepted", createdAt: at(1), respondedAt: at(2) },
        { requesterId: EVE, addresseeId: ME, status: "pending", createdAt: at(3), respondedAt: null },
      ],
    });
    expect(friends).toEqual([
      { name: "Bob", status: "accepted", requestedAt: iso(1), respondedAt: iso(2) },
      { name: "Eve", status: "pending", requestedAt: iso(3), respondedAt: null },
    ]);
  });

  it("keeps a relation whose other account is gone, without a name", () => {
    const { friends } = build({ relations: [{ requesterId: ME, addresseeId: oid(), status: "accepted", createdAt: at(1) }] });
    expect(friends).toEqual([{ name: null, status: "accepted", requestedAt: iso(1), respondedAt: null }]);
  });
});

describe("buildUserExport: bills the person created", () => {
  const BILL = oid();

  it("holds the whole bill, with each participant's name, share and payment", () => {
    const { billsCreated } = build({
      created: stored([
        {
          _id: BILL,
          title: "Dinner",
          description: "Friday",
          stage: "active",
          billStatus: "pending",
          totalPrice: 300,
          splitType: "personal",
          createdAt: at(1),
          publishedAt: at(2),
          receiptImageUrl: "https://res.cloudinary.com/demo/receipt.jpg",
          createdBy: ME,
          items: [{ items: "Rice", qty: 2, unitPrice: 50, price: 100, splitMode: "shared" }],
          participants: [
            { userId: ME, name: "Ann", amount: 100, paymentStatus: "paid", paidAt: at(2) },
            { userId: BOB, name: "Bob", amount: 100, paymentStatus: "unpaid" },
            { guestId: oid(), kind: "guest", name: "Guest Gig", amount: 100, paymentStatus: "paid", paidAt: at(3) },
          ],
        },
      ]),
    });
    expect(billsCreated).toEqual([
      {
        id: String(BILL),
        title: "Dinner",
        description: "Friday",
        stage: "active",
        tripId: null,
        status: "pending",
        total: 300,
        splitType: "personal",
        createdAt: iso(1),
        publishedAt: iso(2),
        receiptImageUrl: "https://res.cloudinary.com/demo/receipt.jpg",
        items: [{ name: "Rice", quantity: 2, unitPrice: 50, price: 100, splitMode: "shared" }],
        participants: [
          { name: "Ann", share: 100, status: "paid", paidAt: iso(2), slip: null },
          { name: "Bob", share: 100, status: "unpaid", paidAt: null },
          { name: "Guest Gig", share: 100, status: "paid", paidAt: iso(3) },
        ],
      },
    ]);
  });

  it("reads old rows: no stage, status, dates or item details, and 'pending' as paid", () => {
    const { billsCreated } = build({
      created: [
        {
          _id: BILL,
          title: "Old",
          totalPrice: 50,
          splitType: "equal",
          createdBy: ME,
          items: [{ items: "Tea", price: 50 }],
          participants: [{ userId: BOB, name: "Bob", amount: 50, paymentStatus: "pending" }],
        },
      ],
    });
    expect(billsCreated[0]).toMatchObject({
      stage: "active",
      status: "paid",
      createdAt: null,
      publishedAt: null,
      description: "",
      receiptImageUrl: "",
      items: [{ name: "Tea", quantity: null, unitPrice: null, price: 50, splitMode: null }],
      participants: [{ name: "Bob", share: 50, status: "paid", paidAt: null }],
    });
  });

  it("leaves out the slips and ids of the other people on it", () => {
    const out = text({
      created: stored([
        {
          _id: BILL,
          title: "Dinner",
          totalPrice: 100,
          createdBy: ME,
          participants: [
            {
              userId: BOB,
              name: "Bob",
              amount: 100,
              paymentStatus: "paid",
              slipInfo: { reference: "OTHER-ref", imageUrl: "https://res.cloudinary.com/demo/OTHER-slip.jpg", publicId: "OTHER-public-id", checkedAt: at(2) },
            },
          ],
        },
      ]),
    });
    expect(out).toContain("Bob");
    expect(out).not.toContain("OTHER-");
    expect(out).not.toContain(String(BOB));
  });
});

describe("buildUserExport: trips", () => {
  it("holds the person's own Transfers, and the slip only where they sent it", () => {
    const slip = { reference: "R1", imageUrl: "https://x/1.jpg", checkedAt: at(3) };
    const transfer = (fromId: unknown, toId: unknown) => ({ fromId, toId, amount: 100, status: "paid", paidAt: at(3), slip });
    const [trip] = build({
      trips: [{ _id: oid(), name: "Khao Yai", status: "summed", makerId: BOB, createdAt: at(1), summedAt: at(2), transfers: [transfer(ME, BOB), transfer(EVE, ME), transfer(EVE, BOB)] }],
    }).trips;
    expect(trip).toMatchObject({ name: "Khao Yai", status: "summed", madeByThem: false });
    expect(trip.transfers).toEqual([
      { direction: "sent", with: "Bob", amount: 100, status: "paid", paidAt: iso(3), slip: { reference: "R1", checkedAt: iso(3), imageUrl: "https://x/1.jpg" } },
      { direction: "received", with: "Eve", amount: 100, status: "paid", paidAt: iso(3) },
    ]);
  });
});

describe("buildUserExport: bills someone else created", () => {
  const BILL = oid();
  const joined = (mine: object) => stored([
    {
      _id: BILL,
      title: "Trip",
      description: "OTHER-description",
      receiptImageUrl: "https://res.cloudinary.com/demo/OTHER-receipt.jpg",
      totalPrice: 900,
      createdBy: BOB,
      createdAt: at(1),
      publishedAt: at(2),
      items: [{ items: "OTHER-item", price: 900 }],
      participants: [
        { userId: BOB, name: "OTHER-owner-row", amount: 111.11, paymentStatus: "paid" },
        { userId: EVE, name: "OTHER-eve", amount: 222.22, paymentStatus: "paid", slipInfo: { reference: "OTHER-ref" } },
        { guestId: oid(), kind: "guest", name: "OTHER-guest", amount: 333.33, paymentStatus: "unpaid" },
        { userId: ME, name: "Ann", amount: 233.34, ...mine },
      ],
    },
  ]);

  it("holds the bill's title, total, creator and dates and the person's own row with their slip", () => {
    const { billsJoined } = build({
      joined: joined({
        paymentStatus: "paid",
        paidAt: at(3),
        slipInfo: { reference: "MY-ref", imageUrl: "https://res.cloudinary.com/demo/mine.jpg", publicId: "slips/mine", provider: "slipok", verified: true, checkedAt: at(3) },
      }),
    });
    expect(billsJoined).toEqual([
      {
        id: String(BILL),
        title: "Trip",
        total: 900,
        createdBy: "Bob",
        createdAt: iso(1),
        publishedAt: iso(2),
        tripId: null,
        share: 233.34,
        status: "paid",
        paidAt: iso(3),
        slip: { reference: "MY-ref", checkedAt: iso(3), imageUrl: "https://res.cloudinary.com/demo/mine.jpg" },
      },
    ]);
  });

  it("holds nothing else of the bill: no other name, amount, slip, item, description or receipt", () => {
    const out = text({ joined: joined({ paymentStatus: "unpaid" }) });
    expect(out).toContain("233.34");
    for (const hidden of ["OTHER-", "111.11", "222.22", "333.33", String(EVE), String(BOB)]) expect(out).not.toContain(hidden);
  });

  it("reads the oldest slip shape, empty texts, as no slip, and 'pending' as paid", () => {
    const { billsJoined } = build({
      joined: joined({ paymentStatus: "pending", slipInfo: { imageUrl: "", provider: "", reference: "", verified: false } }),
    });
    expect(billsJoined[0]).toMatchObject({ status: "paid", slip: null });
  });
});

describe("buildUserExport: notices", () => {
  it("holds the text, the bill, the read state and the time, not who sent it", () => {
    const bill = oid();
    const { notices } = build({
      notices: [
        { type: "BILL_CLOSED", title: "Closed", message: "All paid", billId: bill, isRead: true, createdAt: at(4), fromUserId: BOB } as never,
        { type: "DAILY_UNPAID_SUMMARY", title: "Summary", message: "2 bills" },
      ],
    });
    expect(notices).toEqual([
      { type: "BILL_CLOSED", title: "Closed", message: "All paid", billId: String(bill), isRead: true, createdAt: iso(4) },
      { type: "DAILY_UNPAID_SUMMARY", title: "Summary", message: "2 bills", billId: null, isRead: false, createdAt: null },
    ]);
  });
});

describe("buildUserExport: audit rows", () => {
  it("shows the person's own rows with their email, address and browser", () => {
    const { auditRows } = build({
      auditRows: [
        { action: "LOGIN", actorId: me, actorEmail: "ann@example.com", targetType: "user", targetId: me, ip: "10.0.0.1", userAgent: "Phone", meta: {}, createdAt: at(1) },
        // Written without an email (a slip, a LINE link, a reset from a link).
        { action: "LINE_LINKED", actorId: me, actorEmail: null, targetType: "user", targetId: me, ip: null, userAgent: null, createdAt: at(2) },
      ],
    });
    expect(auditRows).toEqual([
      { createdAt: iso(1), action: "LOGIN", actorEmail: "ann@example.com", targetType: "user", targetId: me, ip: "10.0.0.1", userAgent: "Phone", meta: {} },
      { createdAt: iso(2), action: "LINE_LINKED", actorEmail: "ann@example.com", targetType: "user", targetId: me, ip: null, userAgent: null, meta: {} },
    ]);
  });

  it("calls any other actor 'administrator' and leaves out that person's id, address and browser", () => {
    const over = {
      auditRows: [
        {
          action: "ADMIN_USER_SUSPENDED",
          actorId: String(ADMIN),
          actorEmail: "boss@example.com",
          targetType: "user",
          targetId: me,
          ip: "10.9.9.9",
          userAgent: "Admin browser",
          meta: { name: "Ann", reason: "asked by phone" },
          createdAt: at(1),
        },
      ],
    };
    expect(build(over).auditRows).toEqual([
      {
        createdAt: iso(1),
        action: "ADMIN_USER_SUSPENDED",
        actorEmail: "administrator",
        targetType: "user",
        targetId: me,
        ip: null,
        userAgent: null,
        meta: { reason: "asked by phone" },
      },
    ]);
    expect(text(over)).not.toContain(String(ADMIN));
  });

  it("names nobody for a row the system wrote, such as a failed sign-in", () => {
    const { auditRows } = build({
      auditRows: [
        { action: "LOGIN_FAILED", actorId: "system", actorEmail: null, targetType: "user", targetId: me, ip: "10.6.6.6", userAgent: "x", meta: { email: "ann@example.com", reason: "wrong password" }, createdAt: at(1) },
      ],
    });
    expect(auditRows[0]).toMatchObject({ actorEmail: null, ip: null, userAgent: null, meta: { reason: "wrong password" } });
  });

  it("keeps the facts of a payment and drops the name of who it was for", () => {
    const bill = String(oid());
    const { auditRows } = build({
      auditRows: [
        { action: "PAYMENT_MARKED_PAID", actorId: me, targetType: "bill", targetId: bill, meta: { participant: "OTHER-bob", amount: 100, byHand: true }, createdAt: at(1) },
      ],
    });
    expect(auditRows[0]).toMatchObject({ targetId: bill, meta: { amount: 100, byHand: true } });
    expect(JSON.stringify(auditRows)).not.toContain("OTHER-");
  });

  it("for a person who is an Admin, says nothing about the accounts they acted on", () => {
    const out = text({
      auditRows: [
        { action: "ADMIN_USER_SUSPENDED", actorId: me, targetType: "user", targetId: String(BOB), meta: { name: "OTHER-bob", reason: "OTHER-reason" }, createdAt: at(1) },
        { action: "ADMIN_ROLE_CHANGED", actorId: me, targetType: "user", targetId: String(BOB), meta: { name: "OTHER-bob", from: "user", to: "OTHER-role" }, createdAt: at(1) },
        { action: "ADMIN_BILL_DELETED", actorId: me, targetType: "bill", targetId: String(oid()), meta: { title: "Dinner", owner: String(EVE) }, createdAt: at(1) },
        { action: "ADMIN_AUDIT_EXPORTED", actorId: me, targetType: "system", targetId: null, meta: { rows: 3, filters: { actor: "OTHER-filter" } }, createdAt: at(1) },
        { action: "ADMIN_BILL_UPDATED", actorId: me, targetType: "bill", targetId: "OTHER-bill-id", meta: { title: "OTHER-title", total: 4321.5, previousTotal: 8765.5 }, createdAt: at(1) },
      ],
    });
    expect(out).toContain("ADMIN_USER_SUSPENDED");
    for (const hidden of ["OTHER-", "4321.5", "8765.5", String(BOB), String(EVE)]) expect(out).not.toContain(hidden);
  });

  it("keeps the facts of an Admin's row whose target is the person", () => {
    const { auditRows } = build({
      auditRows: [{ action: "ADMIN_SESSIONS_REVOKED", actorId: me, targetType: "user", targetId: me, meta: { reason: "own phone lost" }, createdAt: at(1) }],
    });
    expect(auditRows[0]).toMatchObject({ targetId: me, meta: { reason: "own phone lost" } });
  });

  it("keeps the six counts of an export of the person's data", () => {
    const counts = { friends: 1, billsCreated: 2, billsJoined: 3, slips: 4, notices: 5, auditRows: 6 };
    const { auditRows } = build({
      auditRows: [{ action: "ADMIN_USER_EXPORTED", actorId: String(ADMIN), targetType: "user", targetId: me, meta: counts, createdAt: at(1) }],
    });
    expect(auditRows[0].meta).toEqual(counts);
  });
});

describe("buildUserExport: an address of another account inside a text", () => {
  // A user name may be anything, an address too; notices fall back to the
  // sender's address when a name is empty (lib/notify.ts).
  it("is hidden wherever it is written, and the person's own address stays", () => {
    const file = build({
      names: new Map([[String(BOB), "bob@example.com"]]),
      relations: [{ requesterId: ME, addresseeId: BOB, status: "accepted" }],
      created: [{ _id: oid(), title: "Pay bob@example.com", totalPrice: 1, createdBy: ME, participants: [{ userId: BOB, name: "bob@example.com", amount: 1 }] }],
      joined: [{ _id: oid(), title: "From BOB@Example.com", totalPrice: 1, createdBy: BOB, participants: [{ userId: ME, name: "Ann", amount: 1 }] }],
      notices: [{ type: "BILL_UPDATED", title: "Edited", message: "bob@example.com แก้ไขบิล ของ Ann@example.com" }],
      auditRows: [{ action: "ADMIN_USER_SUSPENDED", actorId: String(ADMIN), targetType: "user", targetId: me, meta: { reason: "reported by bob@example.com" } }],
    });
    expect(JSON.stringify(file).toLowerCase()).not.toContain("bob@example.com");
    expect(file.friends[0].name).toBe("[email hidden]");
    expect(file.billsCreated[0].title).toBe("Pay [email hidden]");
    expect(file.notices[0].message).toBe("[email hidden] แก้ไขบิล ของ Ann@example.com");
    expect(file.account.email).toBe("ann@example.com");
  });
});

describe("buildUserExport: the person's own address", () => {
  it.each(["o'brien@example.com", '"a b"@example.com'])("is never hidden where the account or their own row names it: %s", (email) => {
    const { account, auditRows } = build({
      user: { _id: ME, name: "Ann", email },
      auditRows: [{ action: "LOGIN", actorId: me, targetType: "user", targetId: me }],
    });
    expect(account.email).toBe(email);
    expect(auditRows[0].actorEmail).toBe(email);
  });

  const message = (text: string) => build({ notices: [{ type: "BILL_UPDATED", title: "t", message: text }] }).notices[0].message;

  it("stays readable in a text when it is not a plain one, and so does the account's own name", () => {
    const file = build({
      user: { _id: ME, name: "ann.work@gmail.com", email: "josé@example.com" },
      notices: [{ type: "BILL_UPDATED", title: "t", message: "ถึง José@example.com ด้วย" }],
    });
    expect(file.notices[0].message).toBe("ถึง José@example.com ด้วย");
    expect(file.account.name).toBe("ann.work@gmail.com");
  });

  it("does not touch a slip's reference or a picture's address", () => {
    const slipInfo = { reference: "0141@SCB.1234", imageUrl: "https://res.cloudinary.com/x/a@2x.jpg", checkedAt: new Date() };
    const file = build({ joined: [{ _id: oid(), title: "T", totalPrice: 1, createdBy: BOB, participants: [{ userId: ME, name: "Ann", amount: 1, slipInfo }] }] });
    expect(JSON.stringify(file)).toContain("0141@SCB.1234");
    expect(JSON.stringify(file)).toContain("a@2x.jpg");
  });

  it.each(["ann@example.com.", "ติดต่อann@example.comนะ", "(ANN@Example.com)", "'ann@example.com',", "=ann@example.com", "อีเมล:ann@example.com"])("stays readable inside a text: %s", (text) => {
    expect(message(text)).toBe(text);
  });
});

describe("buildUserExport: the shapes of another address inside a text", () => {
  const message = (text: string) => build({ notices: [{ type: "BILL_UPDATED", title: "t", message: text }] }).notices[0].message;

  it.each([
    ["ค่าข้าวโอนให้bob@example.comแล้วนะ", "ค่าข้าวโอนให้[email hidden]แล้วนะ"],
    ["to (bob@example.com), now", "to ([email hidden]), now"],
    ["to o'brien@example.com.", "to [email hidden]."],
    ["โทรหาbob@example.comและโทร.081", "โทรหา[email hidden]และโทร.081"],
    ["ann@example.comและbob@example.com", "[email hidden]"],
  ])("a plain address goes and the text around it stays: %s", (text, shown) => {
    expect(message(text)).toBe(shown);
  });

  // Each is accepted by registration and is not Ann's: the whole word goes.
  it.each([
    "a(b)@example.com", "bann@example.com", "o'ann@example.com", "ann@example.com.evil.com",
    "สมชาย@example.com", "สมชาย.a@example.com", "josé.b@example.com",
    "bob@ตัวอย่าง.ไทย", "bob@exämple.com", "bob@mail.example.ไทย", "ann@example.com.ไทย", "ann@example.comé.org",
    "bob@my_host.com", "bob@mail.my_host.com", "ann@example.com_x.com", "ann@example.com!x.org", "ann@example.comไทย.com", "bob@example.comก.evil.com",
    "bob@[127.0.0.1]", "bob@a+b.com", "bob@a/b.com", "bob@a,b.com", "bob@x.-", "x:ann@example.com",
    "bob@example.com,eve@example.com", `${"a".repeat(300)}@example.com`, `${"ก".repeat(600)}@example.com`,
  ])("hides %s", (address) => {
    expect(message(`ถึง ${address} ด้วย`)).toBe("ถึง [email hidden] ด้วย");
  });

  // Left out: a word around Ann's own address, and a domain that is one number, which is a price.
  it("hides every other address registration would accept, whatever it is made of", () => {
    const alphabet = [..."abnx019._-+'\"!,:;()[]<>/&=*ก์ไé", "ann", "example.com", ".com"];
    // A fixed sequence, so a failure can be run again.
    let seed = 40;
    const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const word = () => Array.from({ length: 1 + pick(5) }, () => alphabet[pick(alphabet.length)]).join("");
    let tried = 0;
    for (let i = 0; i < 20_000; i++) {
      const address = `${word()}@${word()}.${word()}`;
      if (address.includes("ann@example.com") || /@\d[\d,]*(\.\d+)?[.,)\]]*$/.test(address)) continue;
      tried++;
      expect(message(address), address).not.toContain("@");
    }
    expect(tried).toBeGreaterThan(15_000);
  });

  it.each(["Coke 2@45.00", "Coke@45.00", "2x@45.00", "ข้าวผัด2@45.00", "ข้าวผัด@฿45.00", "(2@45.00)", "ชา3@1,250.50฿", "2@45.-", "2@45.00/คน", "เจอกัน@13.00น.", "นัด @ร้าน", "ann@home"])("leaves what is no address: %s", (text) => {
    expect(message(text)).toBe(text);
  });

  it.each([
    ["a", "a".repeat(200_000)],
    ["@", "@".repeat(200_000)],
    ["ก@", "ก@".repeat(100_000)],
    ["a@a.", "a@a.".repeat(50_000)],
    ["short words", "a@a.a ".repeat(33_000)],
  ])("is quick on 200,000 characters of %s", (_what, text) => {
    const started = performance.now();
    message(text);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
