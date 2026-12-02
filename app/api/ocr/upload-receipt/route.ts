import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/authOptions';
import { uploadBillReceiptBuffer } from '@/lib/cloudinary';
import { connectMongoDB } from '@/lib/mongodb';
import { idOf } from '@/lib/billAccess';
import { RATE_LIMITS, consumeRateLimit, minutesText } from '@/lib/rateLimit';
import { bodyTooLarge, checkImageUpload, isObjectIdString } from '@/lib/validation';
import Bill from '@/models/bill';

export const runtime = 'nodejs';

// Stores the picture of a receipt. Signed-in users only, pictures only, and
// into a bill's folder only when the bill is the caller's own.
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id ?? '';
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (bodyTooLarge(req.headers.get('content-length'))) {
      return NextResponse.json({ error: 'ไฟล์รูปใหญ่เกินไป' }, { status: 413 });
    }

    const limit = await consumeRateLimit(`receipt-upload:${userId}`, RATE_LIMITS.ocrPerUser);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `อัปโหลดถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` },
        { status: 429 },
      );
    }

    const formData = await req.formData();
    const file = formData.get('file');
    const billIdRaw = formData.get('billId');

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'กรุณาเลือกรูปใบเสร็จ' }, { status: 400 });
    }

    const fileCheck = checkImageUpload(file);
    if (!fileCheck.ok) {
      return NextResponse.json({ error: fileCheck.message }, { status: 400 });
    }

    // The bill id becomes part of the storage path: it must be a real id of a
    // bill the caller owns, never text from the request.
    let folder = 'smart-bill/receipts';
    if (typeof billIdRaw === 'string' && billIdRaw.trim()) {
      const billId = billIdRaw.trim();
      if (!isObjectIdString(billId)) {
        return NextResponse.json({ error: 'ไม่พบบิลนี้' }, { status: 404 });
      }
      await connectMongoDB();
      const bill = await Bill.findById(billId).select('createdBy').lean();
      if (!bill || idOf((bill as { createdBy?: unknown }).createdBy) !== userId) {
        return NextResponse.json({ error: 'ไม่พบบิลนี้' }, { status: 404 });
      }
      folder = `smart-bill/bills/${billId}/receipts`;
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const { secure_url, public_id } = await uploadBillReceiptBuffer(buffer, { folder });

    return NextResponse.json({ ok: true, url: secure_url, publicId: public_id });
  } catch (error) {
    console.error('Receipt upload error:', error);
    return NextResponse.json({ error: 'อัปโหลดรูปไม่สำเร็จ กรุณาลองอีกครั้ง' }, { status: 500 });
  }
}
