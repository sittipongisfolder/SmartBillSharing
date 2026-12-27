import { NextResponse } from "next/server";
import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { RATE_LIMITS, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { htmlToText } from "@/lib/htmlToText";
import { NOT_CONFIGURED, recordServiceResult } from "@/lib/serviceHealth";
import { readReceipt } from "@/lib/receipt/scan";
import { normalizeRawTextForParsing } from "@/lib/receipt/text";
import { OCR_TIMEOUT_MS, SCAN_DEADLINE_MS, TEXT_PARSE_MIN_MS, TEXT_PARSE_TIMEOUT_MS, extractRawTextFromImage, parseBillFromRawTextWithLLM } from "@/lib/receipt/typhoon";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "application/pdf",
]);

const MAX_FILE_SIZE_BYTES = 12 * 1024 * 1024; // 12MB
// The create pages show this after their own "OCR ไม่สำเร็จ: " prefix.
const SCAN_FAILED = "สแกนใบเสร็จไม่สำเร็จ กรุณาลองอีกครั้ง หรือกรอกรายการเอง";

export async function POST(req: Request) {
  // The page's clock starts when it sends, so the deadline counts from arrival.
  const scanStartedAt = Date.now();
  const msLeft = () => SCAN_DEADLINE_MS - (Date.now() - scanStartedAt);

  try {
    // Signed-in users only: every call spends paid OCR quota.
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    // Refused before the body is read into memory (the form adds a little to the file).
    const declaredLength = Number(req.headers.get("content-length") ?? "");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FILE_SIZE_BYTES + 512 * 1024) {
      return NextResponse.json(
        { ok: false, error: "ไฟล์มีขนาดใหญ่เกินกำหนด" },
        { status: 413 },
      );
    }

    const ocrUserId = sessionUser.id;
    const limit = await consumeRateLimit(`ocr:${ocrUserId}`, RATE_LIMITS.ocrPerUser);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: `สแกนใบเสร็จถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}`,
        },
        { status: 429 },
      );
    }

    const formData = await req.formData();
    const file = formData.get("file");

    if (!(file instanceof Blob)) {
      return NextResponse.json(
        { ok: false, error: "กรุณาเลือกรูปใบเสร็จ" },
        { status: 400 },
      );
    }

    const apiKey =
      process.env.OPENTYPHOON_API_KEY ||
      process.env.TYPHOON_API_KEY ||
      process.env.TYPHOON_OCR_API_KEY;

    if (!apiKey) {
      recordServiceResult("typhoon", NOT_CONFIGURED);
      console.error("[OCR] not configured: no Typhoon API key");
      return NextResponse.json(
        { ok: false, error: "ระบบสแกนใบเสร็จยังไม่พร้อมใช้งาน" },
        { status: 500 },
      );
    }

    const baseUrl =
      process.env.OPENTYPHOON_BASE_URL ||
      process.env.TYPHOON_BASE_URL ||
      "https://api.opentyphoon.ai/v1";

    const ocrModel = process.env.TYPHOON_OCR_MODEL || "typhoon-ocr";
    const textModel =
      process.env.TYPHOON_TEXT_MODEL || "typhoon-v2.5-30b-a3b-instruct";

    const mime = (file.type || "").toLowerCase();

    if (!ALLOWED_MIME_TYPES.has(mime)) {
      return NextResponse.json(
        {
          ok: false,
          error: "รองรับเฉพาะไฟล์ JPG, JPEG, PNG และ PDF เท่านั้น",
          detail: { mime: mime || "unknown" },
        },
        { status: 400 },
      );
    }

    const buf = Buffer.from(await file.arrayBuffer());

    if (!buf.length) {
      return NextResponse.json(
        { ok: false, error: "ไฟล์ว่างเปล่า" },
        { status: 400 },
      );
    }

    if (buf.length > MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        {
          ok: false,
          error: "ไฟล์มีขนาดใหญ่เกินกำหนด",
          detail: {
            maxBytes: MAX_FILE_SIZE_BYTES,
            receivedBytes: buf.length,
          },
        },
        { status: 413 },
      );
    }

    const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;


    // 1) Typhoon OCR reads the receipt's text.
    const ocrResp = await extractRawTextFromImage({
      baseUrl,
      apiKey,
      ocrModel,
      dataUrl,
      timeoutMs: Math.min(OCR_TIMEOUT_MS, msLeft()),
    });

    if (!ocrResp.ok) {
      // callTyphoonChat has logged the failure with its stage (and the service's answer).
      return NextResponse.json(
        { ok: false, error: SCAN_FAILED },
        { status: ocrResp.status >= 400 && ocrResp.status < 600 ? ocrResp.status : 502 },
      );
    }

    const rawText = normalizeRawTextForParsing(
      htmlToText((ocrResp.content || "").trim()),
    );

    if (!rawText) {
      return NextResponse.json(
        { ok: false, error: "OCR ไม่สามารถอ่านข้อความจากไฟล์นี้ได้" },
        { status: 422 },
      );
    }

    // 2) The items, the charges and the total from that text; the text model is
    // asked only when they do not add up to the receipt's total.
    const ocrMs = Date.now() - scanStartedAt;
    const result = await readReceipt(rawText, ocrResp.markup, async () => {
      const textMsLeft = msLeft();
      if (textMsLeft < TEXT_PARSE_MIN_MS) {
        console.warn("[OCR] text model skipped", { stage: "text", model: textModel, reason: "deadline", msLeft: textMsLeft });
        return { title: null, items: [], total: null };
      }
      return parseBillFromRawTextWithLLM({ baseUrl, apiKey, textModel, rawText, timeoutMs: Math.min(TEXT_PARSE_TIMEOUT_MS, textMsLeft) });
    });

    // Nothing read is a failure the page can show, never an empty success.
    if (!result) {
      console.info("[OCR] done", { items: 0, hasTotal: false, source: "none" });
      return NextResponse.json({ ok: false, error: SCAN_FAILED }, { status: 422 });
    }

    // Counts and times only: a receipt's text is the user's own data and stays out of the log.
    console.info("[OCR] done", {
      items: result.read.items.length,
      charges: result.read.charges.length,
      hasTotal: result.read.total !== null,
      source: result.source,
      proven: result.proven,
      ocrMs,
      totalMs: Date.now() - scanStartedAt,
    });

    return NextResponse.json({
      ok: true,
      parsed: result.read,
      raw: { mime, size: buf.length, ocrModel, textModel },
    });
  } catch (e: unknown) {
    console.error("[OCR] unhandled error", e);

    return NextResponse.json(
      { ok: false, error: SCAN_FAILED },
      { status: 500 },
    );
  }
}
