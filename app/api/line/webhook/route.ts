// app/api/line/webhook/route.ts
import { NextResponse } from "next/server";
import crypto from "crypto";
import { connectMongoDB } from "@/lib/mongodb";
import LineLinkCode from "@/models/lineLinkCode";
import User from "@/models/user";
import { replyText, verifyLineSignature } from "@/lib/line";
import { RATE_LIMITS, clearRateLimit, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { recordAudit } from "@/lib/audit";
import { asLineString } from "@/lib/lineEvent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type LineSourceUser = { type: "user"; userId: string };

type LineEventFollow = {
  type: "follow";
  replyToken: string;
  source: LineSourceUser;
};

type LineEventMessageText = {
  type: "message";
  replyToken: string;
  source: LineSourceUser;
  message: { type: "text"; text: string };
};

type LineWebhookBody = {
  events: Array<LineEventFollow | LineEventMessageText | Record<string, unknown>>;
};

function hashCode(code: string) {
  const salt = process.env.LINE_LINK_CODE_SALT;
  if (!salt) throw new Error("Missing LINE_LINK_CODE_SALT");
  return crypto.createHash("sha256").update(`${salt}:${code}`).digest("hex");
}

function parseLinkCommand(text: string): string | null {
  const t = text.trim();
  const m =
    t.match(/^link\s+(\d{6})$/i) ||
    t.match(/^ผูกบัญชี\s*(\d{6})$/) ||
    t.match(/^เชื่อมบัญชี\s*(\d{6})$/);
  return m?.[1] ?? null;
}
export async function GET() {
  return Response.json({ ok: true, message: "LINE webhook is up" });
}

export async function POST(request: Request) {
  // ต้องอ่าน raw ก่อน แล้ว verify signature
  const rawBody = await request.text();
  const sig = request.headers.get("x-line-signature") ?? "";
  const secret = process.env.LINE_CHANNEL_SECRET ?? "";

  if (!secret || !sig) return NextResponse.json({ ok: false }, { status: 401 });
  if (!verifyLineSignature(rawBody, sig, secret)) return NextResponse.json({ ok: false }, { status: 401 });

  let body: LineWebhookBody;
  try {
    body = JSON.parse(rawBody) as LineWebhookBody;
  } catch {
    return NextResponse.json({ ok: true });
  }

  const events = body.events ?? [];
  if (events.length === 0) return NextResponse.json({ ok: true });

  await connectMongoDB();

  for (const ev of events) {
    // follow = แอด OA
    if ((ev as LineEventFollow).type === "follow") {
      const e = ev as LineEventFollow;
      await replyText(
        e.replyToken,

        "สวัสดีครับ 👋 ยินดีต้อนรับสู่ SmartBillShare\nเราเป็นระบบแจ้งเตือนบิล/ยอดค้าง/สถานะการจ่ายผ่าน LINE OA พิมพ์อะไรก็ได้เพื่อเริ่มต้น"
      );
      continue;
    }

    // message text
    if ((ev as LineEventMessageText).type === "message") {
      const e = ev as LineEventMessageText;
      if (e.message?.type !== "text") continue;

      const lineUserId = asLineString(e.source?.userId);
      if (!lineUserId) continue;

      const text = asLineString(e.message.text) ?? "";
      const code = parseLinkCommand(text);
      if (!code) {
        const t = text.trim().toLowerCase();
        if (t === "help" || t === "ช่วยเหลือ" || t === "เชื่อมบัญชี") {
          await replyText(e.replyToken, "พิมพ์: LINK 123456 (เอารหัสจากหน้าเว็บ Settings)");
        }
        continue;
      }

      // A 6-digit code can be guessed: a LINE account gets a few tries, then
      // has to wait. Each try is counted before the code is looked up, so
      // messages sent all at once cannot pass the limit together; a success
      // clears the counter. (No counter shared by everyone: one account could
      // fill it and lock every other user out.)
      const attemptKey = `line-link:${lineUserId}`;
      const perUser = await consumeRateLimit(attemptKey, RATE_LIMITS.lineLinkPerLineUser);
      if (!perUser.allowed) {
        await replyText(
          e.replyToken,
          `❌ ใส่รหัสผิดหลายครั้งเกินไป\nกรุณารอ ${minutesText(RATE_LIMITS.lineLinkPerLineUser.windowSeconds)} แล้วสร้างรหัสใหม่จากหน้าเว็บ`,
        );
        continue;
      }

      const codeHash = hashCode(code);

      const linkDoc = await LineLinkCode.findOne({
        codeHash,
        usedAt: null,
        expiresAt: { $gt: new Date() },
      });

      if (!linkDoc) {
        await replyText(e.replyToken, "❌ รหัสไม่ถูกต้องหรือหมดอายุ\nกรุณาสร้างรหัสใหม่จากหน้าเว็บ แล้วลองอีกครั้ง");
        continue;
      }

      // กัน LINE userId ไปผูกกับ user คนอื่น
      const conflict = await User.findOne({
        "line.userId": lineUserId,
        _id: { $ne: linkDoc.userId },
      }).select("_id");

      if (conflict) {
        await replyText(e.replyToken, "❌ LINE นี้ถูกผูกกับบัญชีอื่นแล้ว\nหากต้องการย้าย ให้ยกเลิกการเชื่อมในเว็บก่อน");
        continue;
      }

      // The code is spent first, and only once: two messages with the same
      // code cannot both link.
      const spent = await LineLinkCode.findOneAndUpdate(
        { _id: linkDoc._id, usedAt: null },
        { $set: { usedAt: new Date() } },
      );
      if (!spent) {
        await replyText(e.replyToken, "❌ รหัสนี้ถูกใช้ไปแล้ว\nกรุณาสร้างรหัสใหม่จากหน้าเว็บ");
        continue;
      }

      const { matchedCount } = await User.updateOne(
        { _id: linkDoc.userId, deletedAt: null },
        { $set: { "line.userId": lineUserId, "line.linkedAt": new Date(), lineNotifyEnabled: true } }
      );
      // The account was deleted after it made the code.
      if (matchedCount === 0) {
        await replyText(e.replyToken, "❌ รหัสไม่ถูกต้องหรือหมดอายุ\nกรุณาสร้างรหัสใหม่จากหน้าเว็บ แล้วลองอีกครั้ง");
        continue;
      }
      await clearRateLimit(attemptKey);
      await recordAudit({
        actor: { kind: "user", id: String(linkDoc.userId) },
        action: "LINE_LINKED",
        targetType: "user",
        targetId: String(linkDoc.userId),
      });

      await replyText(e.replyToken, "✅ เชื่อมบัญชีสำเร็จ!\nจากนี้คุณจะได้รับการแจ้งเตือนผ่าน LINE OA");
    }
  }

  return NextResponse.json({ ok: true });
}