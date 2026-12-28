// The outside half of a slip check, for a bill and for a trip's Transfer: the
// question to SlipOK, and the picture's way to Cloudinary.

import { Readable } from "stream";
import type { UploadApiErrorResponse, UploadApiResponse } from "cloudinary";
import { cloudinary } from "@/lib/cloudinary";
import {
  classifyHttpFailure,
  httpFailure,
  NOT_CONFIGURED,
  recordServiceResult,
  recordUpload,
  slipOkCode,
  slipOkFailure,
  thrownFailure,
} from "@/lib/serviceHealth";
import { maskedMatch, namesSomebodyElse } from "@/lib/slipMatch";

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

const digitsOnly = (s?: string) => (s ?? "").replace(/\D/g, "");

export type Payee = { bankAccountNumber?: string; bankAccountName?: string; promptPayPhone?: string };

/** Whether there is a number to match a slip's receiver against. */
export const hasPayout = (payee: Payee | null) => Boolean(digitsOnly(payee?.promptPayPhone) || digitsOnly(payee?.bankAccountNumber));

/**
 * Whether the slip's money went to this person. The account decides; the name
 * can only refuse, and only the account name they gave: the profile name is
 * what friends see, often a nickname.
 */
export function matchPayee(slip: SlipOkNormalized, payee: Payee | null) {
  const phone = digitsOnly(payee?.promptPayPhone);
  const account = digitsOnly(payee?.bankAccountNumber);
  const accountMatched =
    (phone && slip.receiverProxy ? maskedMatch(slip.receiverProxy, phone) : false) ||
    (account && slip.receiverAccount ? maskedMatch(slip.receiverAccount, account) : false);
  const nameDiffers = accountMatched && namesSomebodyElse(payee?.bankAccountName ?? "", slip.receiverNames ?? []);
  return { accountMatched, nameDiffers, receiverMatched: accountMatched && !nameDiffers };
}

/** Why SlipOK's answer cannot be used, in words for the person; null when it can. */
export function slipProblem(slip: SlipOkNormalized): { status: number; message: string } | null {
  if (!slip.ok && slip.unavailable) {
    console.error("Slip service unavailable:", slip.message);
    return { status: 502, message: "ระบบตรวจสลิปขัดข้องชั่วคราว สลิปของคุณยังไม่ถูกใช้ กรุณาลองใหม่ในอีกสักครู่" };
  }
  if (slip.tooEarly) return { status: 400, message: "ธนาคารยังไม่ยืนยันรายการนี้ กรุณารอสักครู่แล้วส่งสลิปเดิมอีกครั้ง" };
  if (!slip.ok) {
    // SlipOK answers in English or Thai; only a Thai answer is shown as it is.
    console.warn("Slip check refused by SlipOK:", slip.message);
    const said = /[\u0E00-\u0E7F]/.test(slip.message) ? `: ${slip.message}` : "";
    return {
      status: 400,
      message: `ตรวจสลิปไม่ผ่าน${said || " กรุณาตรวจว่าเป็นสลิปโอนเงินที่เห็น QR ชัด หรือรอสักครู่ให้ธนาคารยืนยันรายการแล้วลองใหม่"}`,
    };
  }
  if (!(slip.transRef ?? "").trim()) return { status: 400, message: "อ่านเลขอ้างอิงจากสลิปไม่ได้ กรุณาถ่ายรูปสลิปให้ชัดแล้วลองอีกครั้ง" };
  return null;
}

function bufferToStream(buffer: Buffer) {
  const readable = new Readable();
  readable.push(buffer);
  readable.push(null);
  return readable;
}

/** Stores the picture of a slip. The name tells whose it is, so sending the same slip again replaces it. */
export async function uploadSlipToCloudinary(args: {
  file: File;
  /** Under smartbill/slips/: the bill's id, or "trips/" and the trip's. */
  folder: string;
  name: string;
}): Promise<{ imageUrl: string; publicId: string }> {
  const { file, folder, name } = args;

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  const result = await recordUpload(() => new Promise<UploadApiResponse>((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream(
      {
        folder: `smartbill/slips/${folder}`,
        public_id: name,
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

export type SlipOkNormalized = {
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

export async function slipokCheckSlip(args: {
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

/** A transfer made this long before the debt existed cannot be a payment for it. */
const SLIP_AGE_GRACE_MS = 24 * 60 * 60 * 1000;

/** True when the slip's own time says it was made well before the debt was. */
export function slipPredates(transTimestamp: string | undefined, since: unknown): boolean {
  if (!transTimestamp) return false;
  const slipTime = new Date(transTimestamp).getTime();
  const sinceTime = since ? new Date(since as string | Date).getTime() : NaN;
  if (!Number.isFinite(slipTime) || !Number.isFinite(sinceTime)) return false;
  return slipTime < sinceTime - SLIP_AGE_GRACE_MS;
}
