import { NextRequest, NextResponse } from "next/server";
import { requireUser, isSessionUser, ADMIN_NOT_A_USER } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import { maskedMatch, namesSomebodyElse } from "@/lib/slipMatch";
import { RATE_LIMITS, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { bodyTooLarge, checkImageUpload, isObjectIdString } from "@/lib/validation";
import { amountDue, isOwnerRow, isParticipantPaid, paidAmountOf, paidAndDue, reconcilePaid } from "@/lib/billStatus";
import { addSatang, fromSatang, toSatang } from "@/lib/money";
import { hashToken } from "@/lib/tokens";
import Bill from "@/models/bill";
import Guest from "@/models/guest";
import GuestAccessLink from "@/models/guestAccessLink";
import type { HydratedDocument } from "mongoose";
import { cloudinary } from "@/lib/cloudinary";
import { Readable } from "stream";
import type { UploadApiResponse, UploadApiErrorResponse } from "cloudinary";
import {
  notifyBillStatusChanged,
  notifyGuestPaidToOwner,
  notifyBillClosed,
} from "@/lib/notify";
import { recordAudit } from "@/lib/audit";
import {
  classifyHttpFailure,
  httpFailure,
  NOT_CONFIGURED,
  recordServiceResult,
  recordUpload,
  slipOkCode, slipOkFailure,
  thrownFailure,
} from "@/lib/serviceHealth";
import {
  alreadySentForShare,
  claimSlipReference,
  readRow,
  releaseSlipReference,
  writeRow,
  type ParticipantDoc,
  type ParticipantStatus,
  type RowWrite,
  type SlipInfoDb,
} from "@/lib/slipWrite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ✅ billStatus มี pending ได้
type BillStatus = "unpaid" | "pending" | "paid";

type IdLike = string | { toString(): string };

type SlipInfoRes = {
  imageUrl: string;
  publicId: string;
  provider: "slipok";
  reference: string;
  checkedAt: string; // ISO
  verified: boolean;
};

type OwnerPopulated = {
  _id: IdLike;
  name?: string;
  bank?: string;
  bankAccountNumber?: string;
  bankAccountName?: string;
  promptPayPhone?: string;
};

type BillDocFields = {
  createdBy: IdLike | OwnerPopulated;
  participants: ParticipantDoc[];
  billStatus: BillStatus;
};

type BillHydrated = HydratedDocument<BillDocFields>;

type SlipCheckOk = {
  ok: true;
  message: string;
  billId: string;
  billStatus: BillStatus;
  checks: {
    qrValid: boolean;
    receiverMatched: boolean;
    nameMatched: boolean;
    amountMatched: boolean;
    duplicate: boolean;
  };
  slipok?: {
    receiverName?: string;
    receiverProxy?: string;
    receiverAccount?: string;
    transRef?: string;
    transTimestamp?: string;
    amount?: number;
  };
  updatedParticipant: {
    userId?: string;
    guestId?: string;
    paymentStatus: ParticipantStatus;
    slipInfo?: SlipInfoRes;
    paidAt?: string | null;
  };
};

/** `counted`: the money was counted, and a part is still due. */
type SlipCheckErr = { ok: false; message: string; counted?: true };
type SlipCheckResponse = SlipCheckOk | SlipCheckErr;

type GuestAccessLinkLean = {
  _id?: IdLike;
  guestId: IdLike;
  billId: IdLike;
  tokenHash: string;
  tokenLast4?: string;
  isActive?: boolean;
  expiresAt?: Date | null;
  createdAt?: Date;
  lastUsedAt?: Date | null;
};

type GuestLean = {
  _id?: IdLike;
  name?: string;
  displayName?: string;
  guestName?: string;
};

function bufferToStream(buffer: Buffer) {
  const readable = new Readable();
  readable.push(buffer);
  readable.push(null);
  return readable;
}

async function uploadSlipToCloudinary(args: {
  file: File;
  billId: string;
  actorKey: string;
  transRef: string;
}): Promise<{ imageUrl: string; publicId: string }> {
  const { file, billId, actorKey, transRef } = args;

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  const publicId = `${billId}_${actorKey}_${transRef}`;

  const result = await recordUpload(() => new Promise<UploadApiResponse>((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream(
      {
        folder: `smartbill/slips/${billId}`,
        public_id: publicId,
        resource_type: "image",
        overwrite: true,
      },
      (
        error: UploadApiErrorResponse | undefined,
        res: UploadApiResponse | undefined,
      ) => {
        if (error) return reject(error);
        if (!res) {
          return reject(new Error("Cloudinary upload failed: empty response"));
        }
        resolve(res);
      },
    );

    bufferToStream(buffer).pipe(upload);
  }));

  return {
    imageUrl: result.secure_url,
    publicId: result.public_id,
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function toIdString(v: IdLike | null | undefined): string {
  if (!v) return "";
  return typeof v === "string" ? v : v.toString();
}

function digitsOnly(s?: string): string {
  return (s ?? "").replace(/\D/g, "");
}

function isOwnerPopulated(v: unknown): v is OwnerPopulated {
  if (!isObject(v)) return false;
  return "_id" in v;
}

// The receiver match (086xxx7894 / xxx-x-x3109-x) lives in lib/slipMatch.ts.

function normalizeName(s: string) {
  return s.replace(/\s+/g, "").toLowerCase();
}

/** ชื่อ SlipOK อาจไม่ครบ -> ทำแบบหลวม ๆ */
function looseNameMatch(ownerName?: string, receiverName?: string): boolean {
  const a = normalizeName(ownerName ?? "");
  const b = normalizeName(receiverName ?? "");
  if (!a || !b) return false;

  const tokens =
    ownerName
      ?.split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2) ?? [];

  return (
    tokens.some((t) =>
      normalizeName(receiverName ?? "").includes(normalizeName(t)),
    ) ||
    b.includes(a) ||
    a.includes(b)
  );
}

/** A transfer made this long before the bill existed cannot be a payment for it. */
const SLIP_AGE_GRACE_MS = 24 * 60 * 60 * 1000;

/** True when the slip's own time says it was made well before the bill was. */
function slipPredatesBill(transTimestamp: string | undefined, billCreatedAt: unknown): boolean {
  if (!transTimestamp) return false;
  const slipTime = new Date(transTimestamp).getTime();
  const billTime = billCreatedAt ? new Date(billCreatedAt as string | Date).getTime() : NaN;
  if (!Number.isFinite(slipTime) || !Number.isFinite(billTime)) return false;
  return slipTime < billTime - SLIP_AGE_GRACE_MS;
}

/** Why a slip that passed was not counted, in the words a check started now would use. */
function notWrittenText(write: Extract<RowWrite, { done: false }>, actorMode: "user" | "guest"): string {
  if (write.gone === "bill") return "ไม่พบบิลนี้";
  if (write.gone === "row") return actorMode === "guest" ? "คุณไม่ได้อยู่ในบิลนี้แล้ว" : "ไม่พบผู้ร่วมบิลคนนี้ในบิล";
  if (write.row && isParticipantPaid(write.row.paymentStatus)) return "รายการนี้จ่ายแล้ว";
  return SEND_AGAIN_TEXT;
}

const SEND_AGAIN_TEXT = "บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาส่งสลิปอีกครั้ง";

/** A payment was counted, and the share was changed meanwhile so that a part is still due. */
function countedAndDue(counted: number, due: number): SlipCheckErr {
  const message = `รับสลิปแล้ว นับให้ ${counted.toFixed(2)} บาท แต่เจ้าของบิลเพิ่งแก้ยอดของคุณ จึงยังค้างอีก ${due.toFixed(2)} บาท กรุณาโอนส่วนที่ค้างแล้วแนบสลิปใหม่`;
  return { ok: false, message, counted: true };
}

// ---------- SlipOK normalize ----------
type SlipOkNormalized = {
  ok: boolean;
  message: string;
  /** True when the slip service itself failed, not the slip. */
  unavailable?: boolean;
  /** The bank has not confirmed the transfer yet: the same slip can pass later. */
  tooEarly?: boolean;
  transRef?: string;
  transTimestamp?: string;
  amount?: number;
  receiverName?: string;
  /** Every name the slip gives the receiver, Thai and English. */
  receiverNames?: string[];
  receiverProxy?: string;
  receiverAccount?: string;
};

function normalizeSlipOk(json: unknown): SlipOkNormalized {
  const base: SlipOkNormalized = {
    ok: false,
    message: "Invalid SlipOK response",
  };
  if (!isObject(json)) return base;

  const successTop =
    typeof (json as Record<string, unknown>).success === "boolean"
      ? ((json as Record<string, unknown>).success as boolean)
      : undefined;

  const messageTop =
    typeof (json as Record<string, unknown>).message === "string"
      ? ((json as Record<string, unknown>).message as string)
      : undefined;

  const data = isObject((json as Record<string, unknown>).data)
    ? ((json as Record<string, unknown>).data as Record<string, unknown>)
    : null;

  const successData =
    data && typeof data.success === "boolean"
      ? (data.success as boolean)
      : undefined;
  const messageData =
    data && typeof data.message === "string"
      ? (data.message as string)
      : undefined;

  const ok = Boolean(successTop) && Boolean(successData);
  const message = messageData ?? messageTop ?? base.message;

  const transRef =
    data && typeof data.transRef === "string"
      ? (data.transRef as string)
      : undefined;
  const transTimestamp =
    data && typeof data.transTimestamp === "string"
      ? (data.transTimestamp as string)
      : undefined;
  const amount =
    data && typeof data.amount === "number"
      ? (data.amount as number)
      : undefined;

  const receiverObj =
    data && isObject(data.receiver)
      ? (data.receiver as Record<string, unknown>)
      : null;
  const receiverName =
    receiverObj && typeof receiverObj.displayName === "string"
      ? (receiverObj.displayName as string)
      : receiverObj && typeof receiverObj.name === "string"
        ? (receiverObj.name as string)
        : undefined;

  const receiverNames = [receiverObj?.displayName, receiverObj?.name].filter((n): n is string => typeof n === "string");

  const proxyObj =
    receiverObj && isObject(receiverObj.proxy)
      ? (receiverObj.proxy as Record<string, unknown>)
      : null;
  const receiverProxy =
    proxyObj && typeof proxyObj.value === "string"
      ? (proxyObj.value as string)
      : undefined;

  const accountObj =
    receiverObj && isObject(receiverObj.account)
      ? (receiverObj.account as Record<string, unknown>)
      : null;
  const receiverAccount =
    accountObj && typeof accountObj.value === "string"
      ? (accountObj.value as string)
      : undefined;

  return {
    ok,
    message,
    transRef,
    transTimestamp,
    amount,
    receiverName,
    receiverNames,
    receiverProxy,
    receiverAccount,
  };
}

// Vercel stops the function long after this. Not measured (no real call may be
// made in development): the owner sizes it from real slips.
const SLIPOK_LIMIT_MS = 25_000;
/** This bank confirms a transfer only some minutes later (SlipOK's own code). */
const SLIPOK_TOO_EARLY = 1010;

async function slipokCheckSlip(args: {
  file: File;
  amount?: number;
}): Promise<SlipOkNormalized> {
  const branchId = process.env.SLIPOK_BRANCH_ID;
  const apiKey = process.env.SLIPOK_API_KEY;

  if (!branchId || !apiKey) {
    recordServiceResult("slipok", NOT_CONFIGURED);
    console.error("Slip check is not configured: SLIPOK_BRANCH_ID / SLIPOK_API_KEY missing");
    return { ok: false, unavailable: true, message: "SlipOK: not configured" };
  }

  const fd = new FormData();
  fd.append("files", args.file, args.file.name);

  if (
    typeof args.amount === "number" &&
    Number.isFinite(args.amount) &&
    args.amount > 0
  ) {
    fd.append("amount", String(args.amount));
  }

  const url = `https://api.slipok.com/api/line/apikey/${branchId}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "x-authorization": apiKey },
      body: fd,
      cache: "no-store",
      signal: AbortSignal.timeout(SLIPOK_LIMIT_MS),
    });
  } catch (error) {
    recordServiceResult("slipok", thrownFailure(error));
    return { ok: false, unavailable: true, message: "SlipOK: network error" };
  }

  let json: unknown = null;
  try {
    json = await res.json();
  } catch (error) {
    // Not JSON goes by the status; an answer cut off half way is a lost call.
    const cutOff = (error as Error | null)?.name !== "SyntaxError";
    recordServiceResult("slipok", httpFailure(res.status) ?? (cutOff ? thrownFailure(error) : null));
    const outOfTime = cutOff && thrownFailure(error).code === "timeout";
    return { ok: false, unavailable: outOfTime || classifyHttpFailure(res.status) !== null, message: `SlipOK: HTTP ${res.status} (invalid JSON)` };
  }

  const normalized = normalizeSlipOk(json);
  // Our account's fault or SlipOK's own (package expired, quota used up, a bank's data out), whatever
  // the HTTP status: then nothing is wrong with the slip.
  const failure = res.ok && normalized.ok ? null : slipOkFailure(res.status, json);
  recordServiceResult("slipok", res.ok && normalized.ok ? { ok: true } : failure);
  if (failure) {
    console.warn(`SlipOK answered HTTP ${res.status}:`, normalized.message);
    return { ok: false, unavailable: true, message: normalized.message };
  }
  if (slipOkCode(json) === SLIPOK_TOO_EARLY) return { ok: false, tooEarly: true, message: normalized.message };
  if (!res.ok) {
    console.warn(`SlipOK answered HTTP ${res.status}:`, normalized.message);
    // `message` is SlipOK's own words only: the route may show them to the person.
    return { ok: false, message: normalized.message };
  }
  return normalized;
}

// Slips verified before the SlipReference collection existed live only on the
// bills themselves; this scan still finds those. New slips are guarded by the
// unique index in claimSlipReference below.
type DupHit = { billId: string; userId?: string; guestId?: string };

async function findDuplicateSlipReference(
  reference: string,
): Promise<DupHit | null> {
  const doc = await Bill.findOne(
    {
      participants: {
        $elemMatch: { "slipInfo.reference": reference, "slipInfo.verified": true },
      },
    },
    { _id: 1, participants: 1 },
  ).lean();

  if (!doc) return null;

  const d = doc as unknown as {
    _id: IdLike;
    participants?: Array<{
      userId?: IdLike;
      guestId?: IdLike;
      slipInfo?: { reference?: string; verified?: boolean };
    }>;
  };

  const hit = (d.participants ?? []).find(
    (p) =>
      (p.slipInfo?.reference ?? "") === reference && p.slipInfo?.verified === true,
  );

  return {
    billId: toIdString(d._id),
    userId: hit?.userId ? toIdString(hit.userId) : undefined,
    guestId: hit?.guestId ? toIdString(hit.guestId) : undefined,
  };
}

async function resolveGuestName(guestId: string): Promise<string> {
  if (!guestId) return "";

  const guest = (await Guest.findById(guestId)
    .select("name displayName guestName")
    .lean()) as GuestLean | null;

  if (!guest) return "";
  return (
    guest.name?.trim() ||
    guest.displayName?.trim() ||
    guest.guestName?.trim() ||
    ""
  );
}

/** The guest's own row, found by the guest's id: a name could be another guest's. */
function findParticipantIndexForGuest(participants: ParticipantDoc[], guestId: string): number {
  if (!guestId) return -1;
  return participants.findIndex((participant) => toIdString(participant.guestId) === guestId);
}

// ✅ Next 15 params เป็น Promise
type RouteCtx = { params: Promise<{ billId: string }> };

export async function POST(req: NextRequest, { params }: RouteCtx) {
  try {
    // Set only on the signed-in path below; the guest-token path never reads a session.
    let sessionUserId: string | null = null;

    const { billId } = await params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ไม่พบบิลนี้" },
        { status: 404 },
      );
    }

    // Refused before the body is read into memory.
    if (bodyTooLarge(req.headers.get("content-length"))) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ไฟล์สลิปใหญ่เกินไป" },
        { status: 413 },
      );
    }

    const form = await req.formData();
    const fileValue = form.get("file");

    if (!(fileValue instanceof File)) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "กรุณาแนบรูปสลิป" },
        { status: 400 },
      );
    }

    const file = fileValue;
    const fileCheck = checkImageUpload(file);
    if (!fileCheck.ok) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: fileCheck.message },
        { status: 400 },
      );
    }

    const autoPaidRaw = form.get("autoPaid");
    const autoPaid =
      autoPaidRaw === null || autoPaidRaw === undefined
        ? true
        : String(autoPaidRaw) === "true";

    const guestAccessTokenValue = form.get("guestAccessToken");
    const guestAccessToken =
      typeof guestAccessTokenValue === "string" &&
      guestAccessTokenValue.trim().length > 0
        ? guestAccessTokenValue.trim()
        : "";

    const userIdValue = form.get("userId");
    const explicitUserId =
      typeof userIdValue === "string" && userIdValue.trim().length > 0
        ? userIdValue.trim()
        : null;

    await connectMongoDB();

    const billDocRaw = await Bill.findById(billId).populate(
      "createdBy",
      "name bank bankAccountNumber bankAccountName promptPayPhone",
    );
    const billDoc = billDocRaw as unknown as BillHydrated | null;

    if (!billDoc) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ไม่พบบิลนี้" },
        { status: 404 },
      );
    }

    // No payment on a draft: its total and shares can still change before the
    // owner publishes it, and an unpublished draft is deleted after 24 hours.
    if ((billDoc as unknown as { stage?: string }).stage === "draft") {
      return NextResponse.json<SlipCheckResponse>(
        {
          ok: false,
          message:
            "บิลนี้ยังเป็นฉบับร่าง เจ้าของบิลยังไม่ได้ยืนยันยอด กรุณาเก็บสลิปไว้ แล้วแนบอีกครั้งหลังเจ้าของบิลเปิดบิล",
        },
        { status: 409 },
      );
    }

    const ownerId = isOwnerPopulated(billDoc.createdBy)
      ? toIdString(billDoc.createdBy._id)
      : toIdString(billDoc.createdBy);

    const ownerObj = isOwnerPopulated(billDoc.createdBy)
      ? billDoc.createdBy
      : null;

    const ownerName = (ownerObj?.name ?? "").trim();
    const ownerPhone = digitsOnly(ownerObj?.promptPayPhone);
    const ownerBankAcc = digitsOnly(ownerObj?.bankAccountNumber);

    let idx = -1;
    let targetUserId: string | null = null;
    let targetGuestId: string | null = null;
    let actorMode: "user" | "guest" = "user";

    // ✅ ถ้ามี guestAccessToken ให้ใช้ guest flow ก่อนเสมอ
    if (guestAccessToken) {
      const tokenHash = hashToken(guestAccessToken);

      const access = (await GuestAccessLink.findOne({
        tokenHash,
        isActive: true,
      }).lean()) as GuestAccessLinkLean | null;

      if (!access) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: "ลิงก์นี้ใช้ไม่ได้แล้ว กรุณาเปิดลิงก์เชิญจากเจ้าของบิลอีกครั้ง" },
          { status: 403 },
        );
      }

      if (access.expiresAt && access.expiresAt.getTime() < Date.now()) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: "ลิงก์นี้หมดอายุแล้ว กรุณาเปิดลิงก์เชิญจากเจ้าของบิลอีกครั้ง" },
          { status: 403 },
        );
      }

      if (toIdString(access.billId) !== String(billId)) {
        return NextResponse.json<SlipCheckResponse>(
          {
            ok: false,
            message: "ลิงก์นี้ไม่ใช่ของบิลนี้",
          },
          { status: 403 },
        );
      }

      const guestId = toIdString(access.guestId);

      idx = findParticipantIndexForGuest(billDoc.participants, guestId);
      if (idx === -1) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: "คุณไม่ได้อยู่ในบิลนี้แล้ว" },
          { status: 404 },
        );
      }

      targetGuestId = guestId;
      actorMode = "guest";

      await GuestAccessLink.updateOne(
        { _id: access._id },
        { $set: { lastUsedAt: new Date() } },
      );
    } else {
      // A User only: an Admin is refused (403) and no session is 401.
      const sessionUser = await requireUser();
      if (!isSessionUser(sessionUser)) {
        // The page reads "message" from the 401 as before; the Admin refusal is the shared 403 plus "message".
        if (sessionUser.status === 401) {
          return NextResponse.json<SlipCheckResponse>(
            { ok: false, message: "กรุณาเข้าสู่ระบบก่อนส่งสลิป" },
            { status: 401 },
          );
        }
        // The Admin refusal: the shared "error" plus "message", which is what the pay page shows.
        return NextResponse.json({ ok: false, error: ADMIN_NOT_A_USER, message: ADMIN_NOT_A_USER }, { status: 403 });
      }
      sessionUserId = sessionUser.id;

      const targetFromForm = explicitUserId ?? sessionUserId;
      const isOwner = String(ownerId) === String(sessionUserId);
      const isSelf = String(targetFromForm) === String(sessionUserId);

      if (!isSelf && !isOwner) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: "ส่งสลิปแทนคนอื่นไม่ได้" },
          { status: 403 },
        );
      }

      idx = billDoc.participants.findIndex(
        (p) => toIdString(p.userId) === String(targetFromForm),
      );

      if (idx === -1) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: "ไม่พบผู้ร่วมบิลคนนี้ในบิล" },
          { status: 404 },
        );
      }

      targetUserId = targetFromForm;
      actorMode = "user";
    }

    const participant = billDoc.participants[idx];
    if (!participant) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ไม่พบผู้ร่วมบิลคนนี้ในบิล" },
        { status: 404 },
      );
    }

    // "pending" in an older row means paid too: a rejected slip must not undo it.
    if (isParticipantPaid(participant.paymentStatus)) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "รายการนี้จ่ายแล้ว" },
        { status: 409 },
      );
    }

    // What is still due, not the whole share: a part may have been counted
    // before the share was raised. Read once: the slip is checked against this
    // amount and counts for this amount, whatever the share is by then.
    const expectedAmount = amountDue(participant);
    const countedBefore = paidAmountOf(participant);
    const shareAsChecked = fromSatang(addSatang(toSatang(countedBefore), toSatang(expectedAmount)));
    if (!(expectedAmount > 0)) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ไม่มียอดที่ต้องจ่ายในบิลนี้" },
        { status: 409 },
      );
    }

    // Without a PromptPay number or an account there is nothing to match the
    // slip's receiver against: say so before spending a check on it.
    if (!ownerPhone && !ownerBankAcc) {
      return NextResponse.json<SlipCheckResponse>(
        {
          ok: false,
          message: "เจ้าของบิลยังไม่ได้ตั้งบัญชีรับเงิน จึงตรวจสลิปไม่ได้ กรุณาแจ้งเจ้าของบิลให้บันทึกว่าได้รับเงินแทน",
        },
        { status: 409 },
      );
    }

    // Each check costs a call to the slip service: a person gets a few tries.
    const actorKeyForLimit =
      actorMode === "guest" ? `guest:${targetGuestId}` : `user:${sessionUserId}`;
    const limit = await consumeRateLimit(`slip:${actorKeyForLimit}`, RATE_LIMITS.slipCheckPerActor);
    if (!limit.allowed) {
      return NextResponse.json<SlipCheckResponse>(
        {
          ok: false,
          message: `ส่งสลิปถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}`,
        },
        { status: 429 },
      );
    }

    const slip = await slipokCheckSlip({
      file,
      // amount: expectedAmount > 0 ? expectedAmount : undefined,
    });

    if (!slip.ok && slip.unavailable) {
      console.error("Slip service unavailable:", slip.message);
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ระบบตรวจสลิปขัดข้องชั่วคราว สลิปของคุณยังไม่ถูกใช้ กรุณาลองใหม่ในอีกสักครู่" },
        { status: 502 },
      );
    }

    if (slip.tooEarly) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "ธนาคารยังไม่ยืนยันรายการนี้ กรุณารอสักครู่แล้วส่งสลิปเดิมอีกครั้ง" },
        { status: 400 },
      );
    }

    if (!slip.ok) {
      // SlipOK answers in English or Thai; only a Thai answer is shown as it is.
      console.warn("Slip check refused by SlipOK:", slip.message);
      const said = /[\u0E00-\u0E7F]/.test(slip.message) ? `: ${slip.message}` : "";
      return NextResponse.json<SlipCheckResponse>(
        {
          ok: false,
          message: `ตรวจสลิปไม่ผ่าน${said || " กรุณาตรวจว่าเป็นสลิปโอนเงินที่เห็น QR ชัด หรือรอสักครู่ให้ธนาคารยืนยันรายการแล้วลองใหม่"}`,
        },
        { status: 400 },
      );
    }

    const transRef = (slip.transRef ?? "").trim();
    if (!transRef) {
      return NextResponse.json<SlipCheckResponse>(
        {
          ok: false,
          message:
            "อ่านเลขอ้างอิงจากสลิปไม่ได้ กรุณาถ่ายรูปสลิปให้ชัดแล้วลองอีกครั้ง",
        },
        { status: 400 },
      );
    }

    const dup = await findDuplicateSlipReference(transRef);
    const sameBill = dup?.billId === String(billId);
    const sameUser = targetUserId
      ? dup?.userId === String(targetUserId)
      : false;
    const sameGuest = targetGuestId
      ? dup?.guestId === String(targetGuestId)
      : false;

    if (dup && !(sameBill && (sameUser || sameGuest))) {
      return NextResponse.json<SlipCheckResponse>(
        {
          ok: false,
          message: "สลิปนี้ถูกใช้ไปแล้ว ใช้สลิปซ้ำไม่ได้",
        },
        { status: 409 },
      );
    }

    const participantKey =
      actorMode === "guest" ? `guest:${targetGuestId}` : `user:${targetUserId}`;

    // The money of this slip is counted already: the difference needs a new
    // transfer. With nothing counted, sending the same slip again is a double tap.
    if (countedBefore > 0 && (await alreadySentForShare(transRef, billId, participantKey, participant))) {
      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: "สลิปนี้ถูกใช้ไปแล้ว ใช้สลิปซ้ำไม่ได้" },
        { status: 409 },
      );
    }

    const actorKey =
      actorMode === "guest"
        ? `guest_${targetGuestId ?? "unknown"}`
        : `user_${targetUserId ?? "unknown"}`;

    const qrValid = true;

    const accountMatched =
      (ownerPhone && slip.receiverProxy
        ? maskedMatch(slip.receiverProxy, ownerPhone)
        : false) ||
      (ownerBankAcc && slip.receiverAccount
        ? maskedMatch(slip.receiverAccount, ownerBankAcc)
        : false);

    // The profile name is what friends see, often a nickname, so only the
    // account name the owner gave can refuse a slip.
    const nameDiffers = accountMatched && namesSomebodyElse(ownerObj?.bankAccountName ?? "", slip.receiverNames ?? []);
    const receiverMatched = accountMatched && !nameDiffers;

    const nameMatched =
      ownerName && slip.receiverName
        ? looseNameMatch(ownerName, slip.receiverName)
        : false;

    // A slip without an amount proves no amount.
    const amountMatched =
      typeof slip.amount === "number" && Number.isFinite(slip.amount)
        ? toSatang(slip.amount) >= toSatang(expectedAmount)
        : false;

    const tooOld = slipPredatesBill(
      slip.transTimestamp,
      (billDoc as unknown as { createdAt?: Date }).createdAt,
    );

    const verified = qrValid && receiverMatched && amountMatched && !tooOld;

    // A slip that is not counted (refused, or autoPaid false) is kept for the
    // owner to look at, but never in place of the slip that paid the part
    // already counted.
    const keepsSlip = (verified && autoPaid) || countedBefore === 0;
    const { imageUrl, publicId } = keepsSlip
      ? await uploadSlipToCloudinary({ file, billId, actorKey, transRef })
      : { imageUrl: "", publicId: "" };

    // Only a slip that passed every check is recorded as used, so a slip sent
    // to the wrong bill by mistake can still pay its own bill later.
    let claim: "new" | "already-mine" | false = false;
    if (verified) {
      claim = await claimSlipReference(transRef, billId, participantKey);
      if (!claim) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: "สลิปนี้ถูกใช้ไปแล้ว ใช้สลิปซ้ำไม่ได้" },
          { status: 409 },
        );
      }
    }

    const slipInfoDb: SlipInfoDb = {
      imageUrl,
      publicId,
      provider: "slipok",
      reference: transRef,
      checkedAt: new Date(),
      verified,
      // The account alone: a slip refused by its name may still be the money the
      // owner counts by hand, and then it must stay used (keepOldReference).
      receiverMatched: accountMatched && !tooOld,
    };

    const referenceAsChecked = participant.slipInfo?.reference ?? "";
    const prevParticipantStatus = participant.paymentStatus;
    const isTheirs = (p: ParticipantDoc) =>
      targetGuestId ? toIdString(p.guestId) === targetGuestId : toIdString(p.userId) === String(targetUserId);

    const change = (row: ParticipantDoc, ownersOwn: boolean): ParticipantDoc | null => {
      // Someone counted the share, or set it back, while the slip was checked:
      // adding this slip on top would count money twice, or count it for a due
      // that no longer exists.
      if (toSatang(paidAmountOf(row)) !== toSatang(countedBefore)) return null;
      if (verified && autoPaid) {
        const next = { ...row, slipInfo: slipInfoDb, paidAmount: shareAsChecked };
        // Against the share as it is now: raised meanwhile, the rest is still due.
        reconcilePaid(next, ownersOwn);
        return next;
      }
      return isParticipantPaid(row.paymentStatus) ? null : { ...row, slipInfo: slipInfoDb };
    };

    let write: RowWrite = { done: false, row: participant };
    let storedBillStatus = (billDoc as unknown as { billStatus: BillStatus }).billStatus;
    if (keepsSlip) {
      try {
        write = await writeRow({ billId, isTheirs, participantKey, reference: transRef, change });
      } catch (saveError) {
        if (claim === "new") await releaseSlipReference(transRef, billId, participantKey);
        throw saveError;
      }
    } else {
      // Nothing is written: what the answer says about the person is read now.
      const now = await readRow(billId, isTheirs);
      if (now) {
        write = { done: false, row: now.row };
        storedBillStatus = now.billStatus ?? storedBillStatus;
      }
      // Claimed but not to be counted (autoPaid false): it may be sent again.
      if (claim === "new") await releaseSlipReference(transRef, billId, participantKey);
    }

    // More was counted by hand while the slip was checked: that money is this
    // transfer's, so it must not pay a later difference too. A slip that was
    // counted instead would stand on the row as verified.
    const onRowNow = write.row?.slipInfo;
    const otherSlipCounted = !!onRowNow?.verified && (onRowNow.reference ?? "") !== referenceAsChecked;
    const countedByHand =
      !write.done && !!write.row && toSatang(paidAmountOf(write.row)) > toSatang(countedBefore) && !otherSlipCounted;

    if (verified && keepsSlip && !write.done) {
      // The payment was not recorded, so the transfer is free to be used again,
      // but only a row this request created is removed, and not when this slip
      // is on the row (the same one sent twice at once), or when more was counted
      // by hand meanwhile.
      const onRow = onRowNow?.reference === transRef;
      if (claim === "new" && !onRow && !countedByHand) {
        await releaseSlipReference(transRef, billId, participantKey);
      }
      // Counted by hand and raised as well: asking for the slip again would be wrong.
      const stillDue = countedByHand && write.row ? amountDue(write.row) : 0;
      return NextResponse.json<SlipCheckResponse>(
        stillDue > 0 && write.row
          ? countedAndDue(paidAmountOf(write.row), stillDue)
          : { ok: false, message: notWrittenText(write, actorMode) },
        { status: write.gone ? 404 : 409 },
      );
    }

    const stored = write.row ?? participant;
    const money = paidAndDue(stored, isOwnerRow(stored, ownerId));

    await recordAudit({
      actor:
        actorMode === "guest"
          ? { kind: "guest", id: String(targetGuestId) }
          : { kind: "user", id: String(sessionUserId) },
      action: verified ? "SLIP_VERIFIED" : "SLIP_REJECTED",
      targetType: "bill",
      targetId: billId,
      meta: {
        participant: participant.name ?? "",
        expected: expectedAmount,
        slipAmount: typeof slip.amount === "number" ? slip.amount : null,
        receiverMatched,
        nameDiffers,
        amountMatched,
        tooOld,
        paidAmount: money.paidAmount,
        due: money.due,
      },
    });

    if (!verified) {
      // Short when the check began, but the share changed meanwhile: it may not be short now.
      const mayStandForHand = accountMatched && !tooOld && typeof slip.amount === "number" && (!amountMatched || nameDiffers);
      const onlyShort = receiverMatched && !tooOld && typeof slip.amount === "number" && !amountMatched;
      if (mayStandForHand && countedByHand) {
        // What the hand "paid" stood for may be this slip: it stays used, as above.
        await claimSlipReference(transRef, billId, participantKey);
        return NextResponse.json<SlipCheckResponse>(
          money.due > 0 ? countedAndDue(money.paidAmount, money.due) : { ok: false, message: "รายการนี้จ่ายแล้ว" },
          { status: 409 },
        );
      }
      if (onlyShort && (money.due === 0 || toSatang(slip.amount as number) >= toSatang(money.due))) {
        return NextResponse.json<SlipCheckResponse>(
          { ok: false, message: money.due === 0 ? "รายการนี้จ่ายแล้ว" : SEND_AGAIN_TEXT },
          { status: 409 },
        );
      }
      const reason = nameDiffers
        ? "ชื่อบัญชีผู้รับในสลิปไม่ตรงกับชื่อบัญชีของเจ้าของบิล"
        : !receiverMatched
        ? "บัญชีผู้รับในสลิปไม่ตรงกับเจ้าของบิล"
        : typeof slip.amount !== "number"
          ? "อ่านยอดเงินจากสลิปไม่ได้"
          : !amountMatched
            ? `ยอดในสลิปน้อยกว่ายอดที่ต้องจ่าย (${(money.due || expectedAmount).toFixed(2)} บาท)`
            : "สลิปนี้โอนก่อนวันที่สร้างบิล";

      return NextResponse.json<SlipCheckResponse>(
        { ok: false, message: `สลิปไม่ผ่านการตรวจ: ${reason}` },
        { status: 422 },
      );
    }

    try {
      const nextBillStatus = write.done ? write.billStatus : storedBillStatus;
      const nextStatus = stored.paymentStatus;
      const action =
        autoPaid && nextStatus === "paid" ? "paid" : "slip_uploaded";

      if (
        write.done &&
        actorMode === "user" &&
        targetUserId &&
        sessionUserId &&
        (prevParticipantStatus !== nextStatus || action === "slip_uploaded")
      ) {
        await notifyBillStatusChanged({
          billId,
          targetUserId,
          actorUserId: sessionUserId,
          action,
        });
      }

      if (
        write.done &&
        actorMode === "guest" &&
        targetGuestId &&
        (prevParticipantStatus !== nextStatus || action === "slip_uploaded")
      ) {
        const guestName =
          (stored.name ?? "").trim() ||
          (await resolveGuestName(targetGuestId)) ||
          "Guest";

        await notifyGuestPaidToOwner({
          billId,
          guestId: targetGuestId,
          guestName,
          action,
        });
      }

      if (write.done && write.previousBillStatus !== "paid" && nextBillStatus === "paid") {
        await notifyBillClosed({ billId });
      }
    } catch (err) {
      console.error("⚠️ notify (slip-check) failed:", err);
    }

    // The owner raised the share while the slip was checked. The page shows
    // `message` of a refusal, and it has to load the bill again.
    if (autoPaid && money.due > 0) {
      return NextResponse.json<SlipCheckResponse>(countedAndDue(expectedAmount, money.due), { status: 409 });
    }

    const updated = stored;
    const billIdStr = toIdString((billDoc as unknown as { _id: IdLike })._id);

    return NextResponse.json<SlipCheckResponse>({
      ok: true,
      message: `โอนเงินสำเร็จ (ตรวจสอบผ่าน SlipOK แล้ว)`,
      billId: billIdStr,
      billStatus: write.done ? write.billStatus : storedBillStatus,
      checks: {
        qrValid,
        receiverMatched,
        nameMatched,
        amountMatched,
        duplicate: Boolean(dup),
      },
      slipok: {
        receiverName: slip.receiverName,
        receiverProxy: slip.receiverProxy,
        receiverAccount: slip.receiverAccount,
        transRef: slip.transRef,
        transTimestamp: slip.transTimestamp,
        amount: slip.amount,
      },
      updatedParticipant: {
        userId: updated.userId ? toIdString(updated.userId) : undefined,
        guestId: updated.guestId ? toIdString(updated.guestId) : undefined,
        paymentStatus: updated.paymentStatus,
        slipInfo: updated.slipInfo
          ? {
              imageUrl: updated.slipInfo.imageUrl,
              publicId: updated.slipInfo.publicId,
              provider: updated.slipInfo.provider,
              reference: updated.slipInfo.reference,
              checkedAt: updated.slipInfo.checkedAt.toISOString(),
              verified: updated.slipInfo.verified,
            }
          : undefined,
        paidAt: updated.paidAt ? updated.paidAt.toISOString() : null,
      },
    });
  } catch (e: unknown) {
    // The real error stays in the server log; the page gets a plain message.
    console.error("Slip check failed:", e);
    return NextResponse.json<SlipCheckResponse>(
      { ok: false, message: "ตรวจสลิปไม่สำเร็จ กรุณาลองใหม่อีกครั้ง" },
      { status: 500 },
    );
  }
}
