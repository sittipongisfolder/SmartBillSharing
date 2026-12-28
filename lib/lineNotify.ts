// lib/lineNotify.ts
import User from "@/models/user";
import {
  pushText,
  pushTextAndImage,
  pushTextAndImageWithButtons,
  pushTextWithButtons,
} from "@/lib/line";
import { FINDABLE_FIELDS, isFindable } from "@/lib/findableUser";
import { connectMongoDB } from "@/lib/mongodb";
import { ownCloudinaryUrl } from "@/lib/validation";

/** The app's own address, the only place a LINE button may lead. */
function appOrigin(): string {
  const raw = (
    process.env.PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXTAUTH_URL ||
    process.env.VERCEL_URL ||
    "https://smart-bill-sharing.vercel.app"
  ).trim();
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).origin;
  } catch {
    return "https://smart-bill-sharing.vercel.app";
  }
}

// A message holds text typed by users (a bill's title, a name). Only links to
// the app itself become buttons: an address someone typed into a title stays
// plain text, so a bill cannot put a button to another site in a friend's LINE.
function extractUrls(text: string) {
  const origin = appOrigin();
  const matches = (text.match(/https?:\/\/\S+/gi) ?? []).filter((candidate) => {
    try {
      return new URL(candidate).origin === origin;
    } catch {
      return false;
    }
  });
  return Array.from(new Set(matches));
}

function removeUrlsFromText(text: string, urls: string[]) {
  let out = text;
  for (const url of urls) {
    out = out.replace(url, "");
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function getButtonLabel(url: string) {
  if (/\/friends\b/i.test(url)) return "ดูคำขอเพื่อน";
  if (/\/history\b/i.test(url)) return "เปิดบิล";
  if (/\/bills\/[^/]+\/pay$/i.test(url)) return "จ่ายเงิน";
  if (/\/login\b/i.test(url)) return "เข้าสู่ระบบ";
  return "เปิดลิงก์";
}

export async function pushToUserLine(userObjectId: string, text: string) {
  await connectMongoDB();

  const u = await User.findById(userObjectId).select(`line lineNotifyEnabled ${FINDABLE_FIELDS}`);
  // An Admin or a deleted user is never a recipient, linked or not (a missing role is a User).
  if (!isFindable(u)) return { ok: false, reason: "not_recipient" as const };
  const lineUserId = u?.line?.userId as string | undefined;
  const lineNotifyEnabled = u?.lineNotifyEnabled ?? true;

  if (!u || !lineNotifyEnabled || !lineUserId) return { ok: false, reason: "not_linked" as const };

  try {
    const urls = extractUrls(text);
    if (urls.length > 0) {
      await pushTextWithButtons(
        lineUserId,
        removeUrlsFromText(text, urls),
        urls.map((url) => ({ url, label: getButtonLabel(url) }))
      );
    } else {
      await pushText(lineUserId, text);
    }
    return { ok: true as const };
  } catch (e) {
    // เผื่อ user block OA / token ผิด / push fail
    return { ok: false as const, reason: "push_failed" as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Whether a message to this person would go to LINE at all: linked, switched on, and a User. */
export async function isLineRecipient(userObjectId: string): Promise<boolean> {
  await connectMongoDB();
  const u = await User.findById(userObjectId).select(`line lineNotifyEnabled ${FINDABLE_FIELDS}`);
  return isFindable(u) && Boolean(u?.line?.userId) && (u?.lineNotifyEnabled ?? true);
}

// Pictures the app stored itself, nothing else: LINE fetches the address, and
// the bill's picture address once came straight from the browser.
function canUseLineImageUrl(imageUrl: string) {
  return ownCloudinaryUrl(imageUrl) !== "";
}

export async function pushToUserLineWithImage(userObjectId: string, text: string, imageUrl: string) {
  await connectMongoDB();

  const u = await User.findById(userObjectId).select(`line lineNotifyEnabled ${FINDABLE_FIELDS}`);
  // An Admin or a deleted user is never a recipient, linked or not (a missing role is a User).
  if (!isFindable(u)) return { ok: false, reason: "not_recipient" as const };
  const lineUserId = u?.line?.userId as string | undefined;
  const lineNotifyEnabled = u?.lineNotifyEnabled ?? true;

  if (!u || !lineNotifyEnabled || !lineUserId) return { ok: false, reason: "not_linked" as const };

  try {
    const urls = extractUrls(text);
    if (canUseLineImageUrl(imageUrl)) {
      if (urls.length > 0) {
        await pushTextAndImageWithButtons(
          lineUserId,
          removeUrlsFromText(text, urls),
          imageUrl,
          urls.map((url) => ({ url, label: getButtonLabel(url) }))
        );
      } else {
        await pushTextAndImage(lineUserId, text, imageUrl);
      }
    } else {
      if (urls.length > 0) {
        await pushTextWithButtons(
          lineUserId,
          removeUrlsFromText(text, urls),
          urls.map((url) => ({ url, label: getButtonLabel(url) }))
        );
      } else {
        await pushText(lineUserId, text);
      }
    }
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, reason: "push_failed" as const, error: e instanceof Error ? e.message : String(e) };
  }
}