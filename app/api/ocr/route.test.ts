import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

// Only the session, the rate limit's database and the network are mocked. The
// route and its parsers are real. Every Typhoon answer below is made up in the
// shape the service returns: receipts are personal data and stay out of the repo.
const { getServerSession, rateLimitDelay } = vi.hoisted(() => ({ getServerSession: vi.fn(), rateLimitDelay: { ms: 0 } }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("@/lib/rateLimit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rateLimit")>()),
  // A slow database can be simulated: the page's clock runs from the moment it sends.
  consumeRateLimit: () =>
    new Promise((resolve) => setTimeout(() => resolve({ allowed: true, retryAfterSeconds: 0 }), rateLimitDelay.ms)),
}));

// What would be written about Typhoon (the write itself: app/api/serviceHealth.calls.test.ts).
const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/lib/serviceHealth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/serviceHealth")>()),
  recordServiceResult: record,
}));

import { POST } from "@/app/api/ocr/route";

const OCR_MODEL = "typhoon-ocr";
const TEXT_MODEL = "typhoon-v2.5-30b-a3b-instruct";
// The route's failure message, which the create pages show after their own prefix.
const SCAN_FAILED = "สแกนใบเสร็จไม่สำเร็จ กรุณาลองอีกครั้ง หรือกรอกรายการเอง";

// Typhoon OCR 1.5's answer shape: header lines, the item rows as an HTML table
// (qty | name | the row's printed amount), then the summary lines.
const OCR_15_RECEIPT = [
  "Baan Somtam Test",
  "DATE 01/12/69 12:30",
  "",
  "<table><tr><td>1</td><td>Som Tam Thai</td><td>80.00</td></tr><tr><td>4</td><td>Water</td><td>60.00</td></tr><tr><td>2</td><td>Grilled Chicken</td><td>300.00</td></tr><tr><td>1</td><td>Sticky Rice</td><td>20.00</td></tr></table>",
  "",
  "Grand Total 460.00",
].join("\n");

// The same without its total: nothing proves the table's rows, so the text model is asked.
const WITHOUT_TOTAL = OCR_15_RECEIPT.replace("Grand Total 460.00", "");

type Item = { name: string; qty: number; unit_price: number; line_total: number };
type OcrBody = { ok: boolean; error?: string; parsed: { title: string | null; items: Item[]; total: number | null } };
type ContentPart = { type: string; text: string; image_url: { url: string } };

type Answer = { afterMs?: number; content?: string; status?: number; networkError?: boolean; never?: boolean };
type Call = { model: string; body: Record<string, unknown>; at: number };

let calls: Call[] = [];
let answers: Record<string, Answer> = {};

// A Typhoon double that answers per model after a delay and, like fetch,
// rejects with an AbortError when the route's signal aborts first.
function typhoonFetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
  const model = String(body.model);
  calls.push({ model, body, at: Date.now() });
  const a = answers[model] ?? { never: true };
  const signal = init?.signal;
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(new DOMException("This operation was aborted", "AbortError"));
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort);
    if (a.never) return;
    setTimeout(() => {
      if (a.networkError) return reject(new TypeError("fetch failed"));
      const payload = { choices: [{ message: { content: a.content ?? "" } }] };
      resolve(new Response(JSON.stringify(payload), { status: a.status ?? 200 }));
    }, a.afterMs ?? 0);
  });
}

function receiptRequest() {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" }), "r.jpg");
  return new Request("http://localhost/api/ocr", { method: "POST", body: fd });
}

// Runs the route while fake time moves on, as a slow service would let it.
// Time moves a second at a time with real I/O let through in between: reading
// the form is real I/O, and a single jump would pass before the first timer is set.
async function scan(maxMs = 120_000) {
  const startedAt = Date.now();
  let settled = false;
  const pending = POST(receiptRequest()).finally(() => { settled = true; });
  for (let t = 0; t < maxMs && !settled; t += 1_000) {
    await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(1_000);
  }
  const res = await pending;
  const elapsedMs = Date.now() - startedAt;
  return { status: res.status, body: (await res.json()) as OcrBody, elapsedMs };
}

function logged(spy: MockInstance<(...args: unknown[]) => void>) {
  return JSON.stringify(spy.mock.calls);
}

let errorSpy: MockInstance<(...args: unknown[]) => void>;
let warnSpy: MockInstance<(...args: unknown[]) => void>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubEnv("TYPHOON_API_KEY", "test-key");
  vi.stubEnv("TYPHOON_BASE_URL", "https://typhoon.test/v1");
  vi.stubEnv("TYPHOON_OCR_MODEL", OCR_MODEL);
  vi.stubEnv("TYPHOON_TEXT_MODEL", TEXT_MODEL);
  vi.stubGlobal("fetch", vi.fn(typhoonFetch));
  getServerSession.mockResolvedValue({ user: { id: "u1", role: "user" } });
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  calls = [];
  answers = {};
  record.mockClear();
  rateLimitDelay.ms = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/ocr's call to Typhoon OCR", () => {
  // Typhoon OCR 1.5 works only with its own prompt; any other gives a one-line word
  // list. Expected values from the provider's package (typhoon_ocr 0.4.1, ocr_utils.py).
  it("sends the documented prompt, then the image, in one user message, with no system message", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: OCR_15_RECEIPT };
    answers[TEXT_MODEL] = { never: true };

    await scan();

    const ocr = calls.find((c) => c.model === OCR_MODEL)!.body;
    const messages = ocr.messages as Array<{ role: string; content: ContentPart[] }>;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    const [text, image] = messages[0].content;
    expect(text.type).toBe("text");
    expect(text.text.startsWith("Extract all text from the image.")).toBe(true);
    expect(text.text).toContain("- Only return the clean Markdown.");
    expect(text.text).toContain("- Tables: Render tables using <table>...</table> in clean HTML format.");
    expect(text.text).toContain("Describe in Thai.");
    expect(image.type).toBe("image_url");
    expect(image.image_url.url.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(ocr).toMatchObject({ temperature: 0.1, top_p: 0.6, repetition_penalty: 1.1 });
  });
});

describe("POST /api/ocr's text-model step", () => {
  it("uses a ~20-row answer of compact rows that arrives as late as the slowest one measured", async () => {
    // Twenty rows of [name, qty, the row's printed amount]; names differ from the
    // OCR text so the result shows it came from the model, not the line parser.
    const rows = Array.from({ length: 19 }, (_, i) => [`เมนู ${i + 1}`, 1, 20]);
    rows.push(["น้ำเปล่า", 4, 60]);
    answers[OCR_MODEL] = { afterMs: 5_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = {
      // 36 s: the slowest compact answer measured on 2026-12-07 (268 tokens).
      afterMs: 36_000,
      content: JSON.stringify({ title: "Baan Somtam", total: 440, items: rows }),
    };

    const { status, body } = await scan();

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.parsed.items).toHaveLength(20);
    expect(body.parsed.items[0]).toEqual({ name: "เมนู 1", qty: 1, unit_price: 20, line_total: 20 });
    expect(body.parsed.items[19]).toEqual({ name: "น้ำเปล่า", qty: 4, unit_price: 15, line_total: 60 });
    expect(body.parsed.total).toBe(440);
  });

  it("keeps two equal rows of the model's answer as two orders", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = {
      afterMs: 5_000,
      content: JSON.stringify({ title: "Cafe", total: 300, items: [["ชาเย็น", 1, 25], ["ชาเย็น", 1, 25], ["เค้ก", 1, 250]] }),
    };

    const { body } = await scan();

    expect(body.parsed.items.map((it) => it.name)).toEqual(["ชาเย็น", "ชาเย็น", "เค้ก"]);
    expect(body.parsed.total).toBe(300);
  });

  it("totals the model's own rows when the receipt has no total line", async () => {
    // The table's rows add up to 460; the model reads one row differently (470).
    const noTotal = OCR_15_RECEIPT.replace("Grand Total 460.00", "");
    answers[OCR_MODEL] = { afterMs: 5_000, content: noTotal };
    answers[TEXT_MODEL] = {
      afterMs: 5_000,
      content: JSON.stringify({ title: "Baan Somtam", total: null, items: [["ส้มตำไทย", 1, 90], ["น้ำเปล่า", 4, 60], ["ไก่ย่าง", 2, 300], ["ข้าวเหนียว", 1, 20]] }),
    };

    const { body } = await scan();

    expect(body.parsed.items[0].name).toBe("ส้มตำไทย");
    // 90 + 60 + 300 + 20: the items shown, not the table's 460.
    expect(body.parsed.total).toBe(470);
  });
});

// The create screen aborts its request after 90 s (the OCR request's
// AbortController in the create-bill form).
const PAGE_GIVES_UP_MS = 90_000;

describe("POST /api/ocr's time budget", () => {
  it("still answers in time with the table's items when the OCR is slow and the text model hangs", async () => {
    answers[OCR_MODEL] = { afterMs: 65_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { never: true };

    const { status, body, elapsedMs } = await scan();

    expect(elapsedMs).toBeLessThan(PAGE_GIVES_UP_MS);
    expect(status).toBe(200);
    expect(body.parsed.items).toHaveLength(4);
  });

  it("uses the model's rows when they arrive within what a slow OCR left", async () => {
    answers[OCR_MODEL] = { afterMs: 45_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = {
      afterMs: 20_000,
      content: JSON.stringify({ title: "Baan Somtam", total: 460, items: [["ส้มตำไทย", 1, 80], ["น้ำเปล่า", 4, 60], ["ไก่ย่าง", 2, 300], ["ข้าวเหนียว", 1, 20]] }),
    };

    const { body, elapsedMs } = await scan();

    expect(elapsedMs).toBeLessThan(PAGE_GIVES_UP_MS);
    expect(body.parsed.items.map((it) => it.name)).toEqual(["ส้มตำไทย", "น้ำเปล่า", "ไก่ย่าง", "ข้าวเหนียว"]);
  });

  it("gives the OCR call at most 70 s", async () => {
    answers[OCR_MODEL] = { never: true };

    const { status, elapsedMs } = await scan();

    // 70 s: the owner's cap for the OCR call; the fake clock moves a second at a time.
    expect(elapsedMs).toBeGreaterThanOrEqual(70_000);
    expect(elapsedMs).toBeLessThanOrEqual(71_000);
    expect(status).toBe(504);
  });

  it("gives up at the 80 s deadline, counted from the request's arrival, when the OCR never answers", async () => {
    rateLimitDelay.ms = 15_000;
    answers[OCR_MODEL] = { never: true };

    const { status, body, elapsedMs } = await scan();

    // 80 s: the owner's deadline for the whole scan; the fake clock moves a second at a time.
    expect(elapsedMs).toBeLessThanOrEqual(81_000);
    expect(status).toBe(504);
    expect(body).toEqual({ ok: false, error: SCAN_FAILED });
    const failure = errorSpy.mock.calls.find((c) => JSON.stringify(c).includes('"stage":"ocr"'));
    expect(failure?.[1]).toMatchObject({ model: OCR_MODEL, reason: "timeout" });
  });

  it("skips the text model, and says so in the log, when too little time is left", async () => {
    rateLimitDelay.ms = 5_000;
    answers[OCR_MODEL] = { afterMs: 68_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { afterMs: 1_000, content: "{}" };

    const { status, body, elapsedMs } = await scan();

    expect(elapsedMs).toBeLessThan(PAGE_GIVES_UP_MS);
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL]);
    expect(status).toBe(200);
    expect(body.parsed.items).toHaveLength(4);
    const skip = warnSpy.mock.calls.find((c) => JSON.stringify(c).includes('"stage":"text"'));
    expect(skip?.[1]).toMatchObject({ model: TEXT_MODEL, reason: "deadline" });
  });
});

describe("what POST /api/ocr records about Typhoon when time runs out", () => {
  const recorded = () => record.mock.calls.map(([service, outcome]) => [service, outcome]);
  const SUCCESS = ["typhoon", { ok: true }];
  const TIMEOUT = ["typhoon", { ok: false, code: "timeout" }];

  it("the text model cut off early by the scan's own deadline is no failure: the person got a result", async () => {
    answers[OCR_MODEL] = { afterMs: 45_000, content: WITHOUT_TOTAL }; // leaves 35 s of the usual 50
    answers[TEXT_MODEL] = { never: true };
    expect((await scan()).status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(recorded()).toEqual([SUCCESS]);
  });

  it("the text model given its usual time is a timeout", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { never: true };
    expect((await scan()).status).toBe(200);
    expect(recorded()).toEqual([SUCCESS, TIMEOUT]);
  });

  it("the OCR call given its usual time is a timeout; less, because the request came in slowly, is not", async () => {
    answers[OCR_MODEL] = { never: true };
    expect((await scan()).status).toBe(504);
    expect(recorded()).toEqual([TIMEOUT]);
    record.mockClear();
    rateLimitDelay.ms = 15_000;
    expect((await scan()).status).toBe(504);
    expect(recorded()).toEqual([]);
  });

  it("a lost connection counts however little time was left", async () => {
    answers[OCR_MODEL] = { afterMs: 45_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { networkError: true };
    await scan();
    expect(recorded()).toEqual([SUCCESS, ["typhoon", { ok: false, code: "unreachable" }]]);
  });
});

describe("POST /api/ocr when a Typhoon call fails", () => {
  it("logs a text-model timeout with the stage, the model and the elapsed time, and no receipt text", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { never: true };

    await scan();

    const failure = errorSpy.mock.calls.find((c) => JSON.stringify(c).includes('"stage":"text"'));
    expect(failure).toBeDefined();
    const detail = failure![1] as Record<string, unknown>;
    expect(detail.model).toBe(TEXT_MODEL);
    expect(detail.reason).toBe("timeout");
    // At most 50 s for the text model (owner decision); the OCR left it 75 s.
    expect(detail.elapsedMs).toBeGreaterThanOrEqual(50_000);
    expect(detail.elapsedMs).toBeLessThan(51_000);
    expect(logged(errorSpy)).not.toMatch(/Som Tam|Grilled Chicken|Baan Somtam/);
  });

  it("falls back to the OCR table's rows, reading a row's printed amount as its line total", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: OCR_15_RECEIPT };
    answers[TEXT_MODEL] = { never: true };

    const { status, body } = await scan();

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.parsed.items).toEqual([
      { name: "Som Tam Thai", qty: 1, unit_price: 80, line_total: 80 },
      { name: "Water", qty: 4, unit_price: 15, line_total: 60 },
      { name: "Grilled Chicken", qty: 2, unit_price: 150, line_total: 300 },
      { name: "Sticky Rice", qty: 1, unit_price: 20, line_total: 20 },
    ]);
    expect(body.parsed.total).toBe(460);
  });

  it("falls back to the line parser for an answer without a table, reading 'qty name amount' lines", async () => {
    const plainLines = ["DATE 01/12/69 12:30", "2  Iced Tea  100.00", "1  Fried Rice  1250.00", "Wine  1250.00", "1  Iced Coffee  45.00", "1  Iced Coffee  45.00", "Grand Total 2690.00"].join("\n");
    answers[OCR_MODEL] = { afterMs: 5_000, content: plainLines };
    answers[TEXT_MODEL] = { never: true };

    const { body } = await scan();

    expect(body.parsed.items).toEqual([
      { name: "Iced Tea", qty: 2, unit_price: 50, line_total: 100 },
      { name: "Fried Rice", qty: 1, unit_price: 1250, line_total: 1250 },
      { name: "Wine", qty: 1, unit_price: 1250, line_total: 1250 },
      // Two equal lines are two orders.
      { name: "Iced Coffee", qty: 1, unit_price: 45, line_total: 45 },
      { name: "Iced Coffee", qty: 1, unit_price: 45, line_total: 45 },
    ]);
    expect(body.parsed.total).toBe(2690);
  });

  it("logs a text-model answer that is not JSON, without its text, and falls back", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { afterMs: 5_000, content: "Sorry, I cannot read Som Tam Thai." };

    const { body } = await scan();

    expect(body.parsed.items).toHaveLength(4);
    const unreadable = warnSpy.mock.calls.find((c) => JSON.stringify(c).includes('"stage":"text"'));
    expect(unreadable?.[1]).toMatchObject({ model: TEXT_MODEL });
    expect(logged(warnSpy)).not.toMatch(/Som Tam/);
  });

  it("takes the fallback's items from the OCR table only, never from header or summary lines", async () => {
    // The shape of a real receipt: header lines above the table, a void row, and
    // summary labels shifted against the next line's amount ("Rounding 541.04").
    const realShape = [
      "Baan Somtam Test",
      "Print No. 1 By Staff",
      "DATE 01/12/69 12:30",
      "",
      "TABLE A1 (4)",
      "",
      "<table><tr><td>1</td><td>Som Tam Thai</td><td>80.00</td></tr><tr><td>4</td><td>Water</td><td>60.00</td></tr><tr><td>2</td><td>Grilled Chicken</td><td>300.00</td></tr><tr><td>1</td><td>Sticky Rice</td><td>20.00</td></tr><tr><td>-1</td><td>Sticky Rice</td><td>-20.00</td></tr><tr><td>1</td><td>Service Charge</td><td>46.00</td></tr><tr><td>3</td><td>Donut</td><td>100.00</td></tr><tr><td>1</td><td>Iced Tea</td><td>25.00</td></tr><tr><td>1</td><td>Iced Tea</td><td>25.00</td></tr><tr><td>1</td><td>ข้าวผัดรวมมิตร</td><td>120.00</td></tr></table>",
      "",
      "ITEMS :8",
      "Service charge 10% 460.00",
      "Exclude VAT 7% 46.00",
      "Before Rounding 35.42",
      "Rounding 541.04",
      "Total Vat Included -0.04",
      "Signature 541.00",
    ].join("\n");
    answers[OCR_MODEL] = { afterMs: 5_000, content: realShape };
    answers[TEXT_MODEL] = { never: true };

    const { body } = await scan();

    expect(body.ok).toBe(true);
    expect(body.parsed.items).toEqual([
      { name: "Som Tam Thai", qty: 1, unit_price: 80, line_total: 80 },
      { name: "Water", qty: 4, unit_price: 15, line_total: 60 },
      { name: "Grilled Chicken", qty: 2, unit_price: 150, line_total: 300 },
      { name: "Sticky Rice", qty: 1, unit_price: 20, line_total: 20 },
      // 3 for 100 cannot be written as qty x unit in whole satang: one line at its printed total.
      { name: "Donut (×3)", qty: 1, unit_price: 100, line_total: 100 },
      // Two rows are two orders, never merged.
      { name: "Iced Tea", qty: 1, unit_price: 25, line_total: 25 },
      { name: "Iced Tea", qty: 1, unit_price: 25, line_total: 25 },
      { name: "ข้าวผัดรวมมิตร", qty: 1, unit_price: 120, line_total: 120 },
    ]);
    // No total line reads cleanly (an item named with "รวม" is not one), so the
    // total is the items' own sum: 80 + 60 + 300 + 20 + 100 + 25 + 25 + 120.
    expect(body.parsed.total).toBe(730);
  });

  it("does not take a negative summary amount as the total", async () => {
    // OCR shifts a summary label against the next line's number, as on a real receipt.
    const shifted = OCR_15_RECEIPT.replace(
      "Grand Total 460.00",
      ["Service charge 10% 46.00", "Exclude VAT 7% 35.42", "Total Vat Included -0.42"].join("\n"),
    );
    answers[OCR_MODEL] = { afterMs: 5_000, content: shifted };
    answers[TEXT_MODEL] = { never: true };

    const { body } = await scan();

    expect(body.ok).toBe(true);
    // 80 + 60 + 300 + 20: the items' own sum, since no positive total line is left.
    expect(body.parsed.total).toBe(460);
  });

  it("reads table cells written other ways: a whole-number quantity, a long plain amount, a currency mark, a trailing '.-'", async () => {
    const otherCells = "<table><tr><td>1.00</td><td>Fried Rice</td><td>1250</td></tr><tr><td>2</td><td>Tea</td><td>฿120</td></tr><tr><td>1</td><td>Cake</td><td>95.-</td></tr><tr><td>1</td><td>Juice</td><td>45฿</td></tr><tr><td>1</td><td>Soup</td><td>80.00 THB</td></tr><tr><td>1</td><td>Salad</td><td>60 บาท</td></tr></table>";
    answers[OCR_MODEL] = { afterMs: 5_000, content: otherCells };
    answers[TEXT_MODEL] = { never: true };

    const { body } = await scan();

    expect(body.parsed.items).toEqual([
      { name: "Fried Rice", qty: 1, unit_price: 1250, line_total: 1250 },
      { name: "Tea", qty: 2, unit_price: 60, line_total: 120 },
      { name: "Cake", qty: 1, unit_price: 95, line_total: 95 },
      { name: "Juice", qty: 1, unit_price: 45, line_total: 45 },
      { name: "Soup", qty: 1, unit_price: 80, line_total: 80 },
      { name: "Salad", qty: 1, unit_price: 60, line_total: 60 },
    ]);
  });

  it.each(["506.00", "506", "506.-"])("reads a total row written inside the OCR table (%s) as the total, not as an item", async (amount) => {
    const totalInTable = OCR_15_RECEIPT.replace("</table>", `<tr><td>Grand Total</td><td>${amount}</td></tr></table>`).replace("Grand Total 460.00", "");
    answers[OCR_MODEL] = { afterMs: 5_000, content: totalInTable };
    answers[TEXT_MODEL] = { never: true };

    const { body } = await scan();

    expect(body.parsed.items).toHaveLength(4);
    // The printed total (with service charge), not the items' sum of 460.
    expect(body.parsed.total).toBe(506);
  });

  it("takes the Total row, not the Sub Total row, as the total", async () => {
    const subAndTotal = OCR_15_RECEIPT.replace("</table>", "<tr><td>Sub Total</td><td>460.00</td></tr><tr><td>Total</td><td>506.00</td></tr></table>").replace("Grand Total 460.00", "");
    answers[OCR_MODEL] = { afterMs: 5_000, content: subAndTotal };
    answers[TEXT_MODEL] = { never: true };

    const { body } = await scan();

    expect(body.parsed.total).toBe(506);
  });

  it("does not take a refused item row named with 'รวม' for the total, nor let it reject a right model answer", async () => {
    // "1 x" is no quantity the table reads; the row is left out of the items and of the total search.
    const refusedRow = OCR_15_RECEIPT.replace("</table>", "<tr><td>1 x</td><td>ข้าวรวม</td><td>20.00</td></tr></table>").replace("Grand Total 460.00", "");
    answers[OCR_MODEL] = { afterMs: 5_000, content: refusedRow };
    answers[TEXT_MODEL] = {
      afterMs: 5_000,
      content: JSON.stringify({ title: "Baan Somtam", total: null, items: [["ส้มตำไทย", 1, 80], ["น้ำเปล่า", 4, 60], ["ไก่ย่าง", 2, 300], ["ข้าวเหนียว", 1, 20], ["ข้าวรวม", 1, 20]] }),
    };

    const { body } = await scan();

    expect(body.parsed.items.map((it) => it.name)).toEqual(["ส้มตำไทย", "น้ำเปล่า", "ไก่ย่าง", "ข้าวเหนียว", "ข้าวรวม"]);
    expect(body.parsed.total).toBe(480);
  });

  it("uses the receipt's total, not the model's, when the model's rows are rejected", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: OCR_15_RECEIPT };
    answers[TEXT_MODEL] = { afterMs: 5_000, content: JSON.stringify({ title: "X", total: 999, items: [["ส้มตำไทย", 1, 80]] }) };

    const { body } = await scan();

    expect(body.parsed.items).toHaveLength(4);
    expect(body.parsed.total).toBe(460);
  });

  it("answers the failure message when the OCR table has no row it can read, rather than reading the summary lines", async () => {
    // A table in another column order (name | qty | amount), and summary lines below.
    const otherOrder = [
      "<table><tr><td>Som Tam Thai</td><td>1</td><td>80.00</td></tr><tr><td>Water</td><td>4</td><td>60.00</td></tr></table>",
      "Rounding 541.04",
      "Signature 541.00",
    ].join("\n");
    answers[OCR_MODEL] = { afterMs: 5_000, content: otherOrder };
    answers[TEXT_MODEL] = { never: true };

    const { status, body } = await scan();

    expect(status).toBe(422);
    expect(body).toEqual({ ok: false, error: SCAN_FAILED });
  });

  it.each([
    "**OCR Detected Words:** Water, 60.00",
    "Receipt\n**OCR Detected Words**: Water, 60.00",
    "### Detected Words: Water, 60.00",
  ])("answers the failure message for a short word list that ends in an amount (%j)", async (content) => {
    answers[OCR_MODEL] = { afterMs: 5_000, content };
    answers[TEXT_MODEL] = { never: true };

    const { status, body } = await scan();

    expect(status).toBe(422);
    expect(body).toEqual({ ok: false, error: SCAN_FAILED });
  });

  it("answers the failure message, not an empty success, when nothing could be read from a word list", async () => {
    // What Typhoon OCR answered to a free-form prompt: one line, labels cut off from their numbers.
    answers[OCR_MODEL] = {
      afterMs: 5_000,
      content: "**OCR Detected Words:** Baan, Somtam, Test, Som, Tam, Thai, 80.00, Water, 60.00, Grand, Total, 460.00",
    };
    answers[TEXT_MODEL] = { never: true };

    const { status, body } = await scan();

    expect(status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.error).toBe(SCAN_FAILED);
  });

  it("logs an OCR network error with its stage and answers the failure message", async () => {
    answers[OCR_MODEL] = { afterMs: 2_000, networkError: true };

    const { status, body } = await scan();

    expect(status).toBe(500);
    expect(body).toEqual({ ok: false, error: SCAN_FAILED });
    const failure = errorSpy.mock.calls.find((c) => JSON.stringify(c).includes('"stage":"ocr"'));
    expect(failure?.[1]).toMatchObject({ model: OCR_MODEL, reason: "network" });
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL]);
  });
});

// A receipt of the shape that was read as 3,470.00 for 3,998.00 (27 December): a cancelled
// row, a service charge and VAT that are not a clean 10% and 7%, a rounding, and every
// label under the table beside the next line's amount. Names and numbers are made up.
const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
const REAL_SHAPE = [
  "Baan Somtam Test",
  "TABLE A1 (4)",
  `<table>${row("1", "Vegetable Fried Rice", "160.00")}${row("2", "Omelette", "300.00")}${row("4", "Water", "120.00")}${row("2", "ทับทิมกรอบ", "130.00")}${row("-1", "ทับทิมกรอบ", "-65.00")}</table>`,
  "ITEMS :8",
  "Service charge 10% 645.00",
  "Exclude VAT 7% 63.70",
  "Before Rounding 47.38",
  "Rounding 756.08",
  "Total Vat Included -0.08",
  "Signature 756.00",
].join("\n");

describe("POST /api/ocr when the read adds up to the receipt's total", () => {
  type Full = { items: Item[]; charges: unknown[]; total: number; total_printed: boolean };

  it("gives the real total: the cancelled dish off, the charges as printed, and no second call", async () => {
    answers[OCR_MODEL] = { afterMs: 6_000, content: REAL_SHAPE };
    answers[TEXT_MODEL] = { never: true };

    const { status, body, elapsedMs } = await scan();

    const read = body.parsed as unknown as Full;
    expect(status).toBe(200);
    expect(read.items).toEqual([
      { name: "Vegetable Fried Rice", qty: 1, unit_price: 160, line_total: 160 },
      { name: "Omelette", qty: 2, unit_price: 150, line_total: 300 },
      { name: "Water", qty: 4, unit_price: 30, line_total: 120 },
      { name: "ทับทิมกรอบ", qty: 1, unit_price: 65, line_total: 65 },
    ]);
    expect(read.charges).toEqual([
      { kind: "service_charge", name: "ค่าบริการ", value: "63.7", unit: "baht", printedPercent: 10 },
      { kind: "vat", name: "VAT", value: "47.38", unit: "baht", printedPercent: 7 },
    ]);
    expect(read).toMatchObject({ total: 756, total_printed: true });
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL]);
    expect(elapsedMs).toBeLessThan(8_000);
  });

  it("asks the text model when a dish was read wrong, and keeps its answer when that one adds up", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: REAL_SHAPE.replace("300.00", "800.00") };
    answers[TEXT_MODEL] = { afterMs: 5_000, content: JSON.stringify({ title: "Baan", total: 756, items: [["ข้าวผัดผัก", 1, 160], ["ไข่เจียว", 2, 300], ["น้ำ", 4, 120], ["ทับทิมกรอบ", 1, 65]] }) };

    const { body } = await scan();

    const read = body.parsed as unknown as Full;
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL, TEXT_MODEL]);
    expect(read.items.map((it) => it.name)).toEqual(["ข้าวผัดผัก", "ไข่เจียว", "น้ำ", "ทับทิมกรอบ"]);
    expect(read.charges).toHaveLength(2);
    expect(read.total).toBe(756);
  });

  it("invents no charge when nothing adds up: the printed total goes along for the person to compare", async () => {
    const wrong = OCR_15_RECEIPT.replace("Grand Total 460.00", "Service charge 10% 46.00\nGrand Total 900.00");
    answers[OCR_MODEL] = { afterMs: 5_000, content: wrong };
    answers[TEXT_MODEL] = { status: 500 };

    const { body } = await scan();

    expect(body.parsed).toMatchObject({ charges: [], total: 900, total_printed: true });
    expect(body.parsed.items).toHaveLength(4);
  });

  it.each([[756, { total: 756, total_printed: true }], [999, { total: 1445, total_printed: false }]])("keeps the model's total beside rows that do not fit it only when the receipt prints it (%d)", async (total, want) => {
    // A dish read wrong, the labels shifted: no total line reads cleanly here.
    answers[OCR_MODEL] = { afterMs: 5_000, content: REAL_SHAPE.replace("120.00", "855.00") };
    answers[TEXT_MODEL] = { afterMs: 5_000, content: JSON.stringify({ title: "Baan", total, items: [["ข้าวผัดผัก", 1, 160]] }) };
    expect((await scan()).body.parsed).toMatchObject({ charges: [], ...want });
  });

  it("says when the total is only the items' own sum", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: WITHOUT_TOTAL };
    answers[TEXT_MODEL] = { status: 500 };
    expect((await scan()).body.parsed).toMatchObject({ total: 460, total_printed: false });
  });

  it.each([
    ["rows numbered 1, 2, 3 beside a total that fits", `<table>${row("1", "Rice", "100.00")}${row("2", "Soup", "80.00")}${row("3", "Tea", "40.00")}</table>\nTotal 220.00`],
    ["two rows numbered 1, 2", `<table>${row("1", "Rice", "100.00")}${row("2", "Soup", "200.00")}</table>\nTotal 300.00`],
    ["rows numbered 1, 2, 4", `<table>${row("1", "Rice", "100.00")}${row("2", "Soup", "200.00")}${row("4", "Tea", "200.00")}</table>\nTotal 500.00`],
    ["codes before the names", `<table>${row("205", "Rice", "205.00")}${row("101", "Soup", "101.00")}</table>\nTotal 306.00`],
    ["a name first and two whole numbers", `<table>${row("Rice", "50", "2", "100.00")}</table>\nTotal 100.00`],
    ["numbered lines without a table", "Baan Test\n1  Rice  100.00\n2  Soup  80.00\n3  Tea  45.00\nTotal 225.00"],
    ["a number, a name, a quantity and an amount", `<table>${row("1", "Rice", "2", "100.00")}${row("4", "Soup", "1", "80.00")}</table>\nTotal 180.00`],
  ])("still asks the text model for %s: the quantity is not sure", async (_what, content) => {
    answers[OCR_MODEL] = { afterMs: 5_000, content };
    answers[TEXT_MODEL] = { status: 500 };
    await scan();
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL, TEXT_MODEL]);
  });

  it.each([
    ["a name, a quantity and an amount", `<table>${row("Item", "Qty", "Amount")}${row("Rice", "2", "100.00")}${row("Soup", "1", "80.00")}</table>\nTotal 180.00`, "Rice"],
    ["a name, a quantity, a price and an amount", `<table>${row("Rice", "2", "50.00", "100.00")}${row("Soup", "1", "80.00", "80.00")}</table>\nTotal 180.00`, "Rice"],
    ["lines without a table, the shop's name above them", "Baan Test\n2  Rice  100.00\n1  Soup  80.00\nTotal 180.00", "Rice"],
  ])("reads %s without a second call", async (_what, content, name) => {
    answers[OCR_MODEL] = { afterMs: 5_000, content };
    answers[TEXT_MODEL] = { status: 500 };
    const { body } = await scan();
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL]);
    expect(body.parsed.items.map((it) => [it.name, it.qty, it.line_total])).toEqual([[name, 2, 100], ["Soup", 1, 80]]);
  });

  it("without a table, a line is a dish or a charge, never both", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: "Baan Test\n3  Rice  405.00\n1  Soup  25.00\nSubtotal 430.00\nส่วนลด 86.00\nTotal 344.00\nVISA 344.00" };
    answers[TEXT_MODEL] = { status: 500 };
    const { body } = await scan();
    const read = body.parsed as unknown as Full;
    expect(read.items.map((it) => it.name)).toEqual(["Rice", "Soup"]);
    expect(read.charges).toEqual([{ kind: "food_discount", name: "ส่วนลด", value: "86", unit: "baht" }]);
    expect(read.total).toBe(344);
  });

  it("without a table and without a total under a discount, nothing is proven", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: "Baan Test\n3  Rice  405.00\n1  Soup  25.00\nSubtotal 430.00\nส่วนลด 86.00\nVISA 344.00" };
    answers[TEXT_MODEL] = { status: 500 };
    await scan();
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL, TEXT_MODEL]);
  });

  it("a dish the OCR lost: the charges are read, and the food's printed total goes along", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: REAL_SHAPE.replace(row("2", "Omelette", "300.00"), "") };
    answers[TEXT_MODEL] = { status: 500 };
    const { body } = await scan();
    const read = body.parsed as unknown as Full;
    expect(read).toMatchObject({ total: 756, total_printed: true, items_total: 645 });
    expect(read.charges).toHaveLength(2);
    // 160 + 120 + 65, the cancelled dessert off: 300 of food is missing.
    expect(read.items.map((it) => it.line_total)).toEqual([160, 120, 65]);
  });

  it("takes a cancelled row off once, also when the model did so already", async () => {
    answers[OCR_MODEL] = { afterMs: 5_000, content: REAL_SHAPE.replace(row("4", "Water", "120.00"), "") };
    answers[TEXT_MODEL] = { afterMs: 5_000, content: JSON.stringify({ title: "Baan", total: 756, items: [["Vegetable Fried Rice", 1, 160], ["Omelette", 2, 300], ["ทับทิมกรอบ", 1, 65]] }) };
    const read = (await scan()).body.parsed as unknown as Full;
    expect(read.items.map((it) => [it.name, it.qty])).toEqual([["Vegetable Fried Rice", 1], ["Omelette", 2], ["ทับทิมกรอบ", 1]]);
    // 645 - 525: the water.
    expect(read).toMatchObject({ total: 756, items_total: 645 });
  });

  it.each([
    ["a cancelled row whose dish was lost", REAL_SHAPE.replace(row("2", "ทับทิมกรอบ", "130.00"), "")],
    ["a VAT alone, which the prices may hold", `<table>${row("2", "Rice", "400.00")}</table>\nSub Total 953.27\nVAT 7% 66.73\nTotal 1020.00`],
  ])("does not say how much food is missing for %s", async (_what, content) => {
    answers[OCR_MODEL] = { afterMs: 5_000, content };
    answers[TEXT_MODEL] = { status: 500 };
    expect((await scan()).body.parsed).toMatchObject({ items_total: null, charges: [] });
  });

  it.each([
    ["an unnumbered charge among numbered dishes", "Baan Test\n1  Rice  100.00\n2  Soup  80.00\nCorkage  40.00\nTotal 220.00"],
    ["บริการ by itself is a charge, not a dish", "Baan Test\n2  Rice  100.00\n1  Soup  80.00\nบริการ  18.00\nTotal 180.00"],
  ])("asks the text model for %s", async (_what, content) => {
    answers[OCR_MODEL] = { afterMs: 5_000, content };
    answers[TEXT_MODEL] = { status: 500 };
    await scan();
    expect(calls.map((c) => c.model)).toEqual([OCR_MODEL, TEXT_MODEL]);
  });
});
