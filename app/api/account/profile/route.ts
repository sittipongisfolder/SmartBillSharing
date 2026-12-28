import { NextResponse } from 'next/server';
import { requireUser, isSessionUser } from '@/lib/adminAuth';
import { connectMongoDB } from '@/lib/mongodb';
import User from '@/models/user';
import { isKnownBank, normalizeBankName } from '@/lib/banks';
import { recordAudit, userActor } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type PatchBody = {
  bank?: string;
  bankAccountNumber?: string;
  bankAccountName?: string;
  name?: string;
  promptPayPhone?: string;
};


export async function GET() {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    if (!sessionUser.email) {
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 });
    }

    await connectMongoDB();

    const user = await User.findOne({ email: sessionUser.email }).select(
      'name email bank bankAccountNumber bankAccountName promptPayPhone role emailVerifiedAt'
    );

    if (!user) {
      return NextResponse.json({ ok: false, message: 'ไม่พบบัญชีผู้ใช้' }, { status: 404 });
    }

    return NextResponse.json(
      {
        ok: true,
        profile: {
          name: user.name,
          email: user.email,
          bank: user.bank,
          bankAccountNumber: user.bankAccountNumber,
          bankAccountName: user.bankAccountName,
          promptPayPhone: user.promptPayPhone,
          role: user.role,
          emailVerified: Boolean(user.emailVerifiedAt),
        },
      },
      { status: 200 }
    );
  } catch (err) {
    console.error(err);
    return NextResponse.json({ ok: false, message: 'Server error' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    if (!sessionUser.email) {
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 });
    }

    const body = ((await req.json().catch(() => null)) ?? {}) as PatchBody;

    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : undefined;
    // Saved under the bank's one spelling, whatever the page sent.
    const bank = typeof body.bank === 'string' ? normalizeBankName(body.bank) : undefined;
    const bankAccountNumber =
      typeof body.bankAccountNumber === 'string' ? body.bankAccountNumber.trim() : undefined;
    const bankAccountName =
      typeof body.bankAccountName === 'string' ? body.bankAccountName.replace(/\s+/g, ' ').trim().slice(0, 100) : undefined;
    const promptPayPhone =
      typeof body.promptPayPhone === 'string' ? body.promptPayPhone.trim() : undefined;
    // validate
    if (bank !== undefined && bank.length > 0 && !isKnownBank(bank)) {
      return NextResponse.json({ ok: false, message: 'ธนาคารไม่ถูกต้อง' }, { status: 400 });
    }

    if (bankAccountNumber !== undefined) {
      if (!/^\d{10,12}$/.test(bankAccountNumber)) {
        return NextResponse.json(
          { ok: false, message: 'กรุณากรอกเลขบัญชี 10-12 หลัก (ตัวเลขเท่านั้น)' },
          { status: 400 }
        );
      }
    }

    const updateSet: Record<string, string> = {};
    const updateUnset: Record<string, ''> = {};

    if (name) updateSet.name = name;
    if (bank) updateSet.bank = bank;
    if (bankAccountNumber) updateSet.bankAccountNumber = bankAccountNumber;
    if (bankAccountName) updateSet.bankAccountName = bankAccountName;
    else if (bankAccountName === '') updateUnset.bankAccountName = '';
    if (promptPayPhone !== undefined) {
      if (promptPayPhone.length > 0 && !/^0\d{9}$/.test(promptPayPhone)) {
        return NextResponse.json(
          { ok: false, message: 'กรุณากรอกเบอร์พร้อมเพย์ 10 หลัก (ตัวเลขเท่านั้น)' },
          { status: 400 }
        );
      }

      if (promptPayPhone.length > 0) {
        updateSet.promptPayPhone = promptPayPhone;
      } else {
        updateUnset.promptPayPhone = '';
      }
    }

    if (Object.keys(updateSet).length === 0 && Object.keys(updateUnset).length === 0) {
      return NextResponse.json({ ok: false, message: 'ไม่มีข้อมูลให้อัปเดต' }, { status: 400 });
    }

    await connectMongoDB();

    const res = await User.updateOne(
      { email: sessionUser.email },
      {
        ...(Object.keys(updateSet).length > 0 ? { $set: updateSet } : {}),
        ...(Object.keys(updateUnset).length > 0 ? { $unset: updateUnset } : {}),
      }
    );
    if (res.matchedCount === 0) {
      return NextResponse.json({ ok: false, message: 'ไม่พบบัญชีผู้ใช้' }, { status: 404 });
    }

    // Which fields changed, not their values: an account number is not for the trail.
    await recordAudit({
      actor: userActor(sessionUser),
      action: 'PROFILE_UPDATED',
      targetType: 'user',
      targetId: sessionUser.id,
      meta: { fields: [...Object.keys(updateSet), ...Object.keys(updateUnset)] },
    });

    return NextResponse.json({ ok: true, message: 'บันทึกข้อมูลสำเร็จ' }, { status: 200 });
  } catch (err) {
    // Another account already holds this name, account number or PromptPay phone.
    if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000) {
      const field = Object.keys((err as { keyPattern?: Record<string, unknown> }).keyPattern ?? {})[0] ?? '';
      const message =
        field === 'promptPayPhone'
          ? 'เบอร์พร้อมเพย์นี้ถูกใช้งานแล้ว'
          : 'ข้อมูลนี้ถูกใช้โดยบัญชีอื่นแล้ว';
      return NextResponse.json({ ok: false, message }, { status: 409 });
    }
    console.error(err);
    return NextResponse.json({ ok: false, message: 'บันทึกไม่สำเร็จ กรุณาลองอีกครั้ง' }, { status: 500 });
  }
}
