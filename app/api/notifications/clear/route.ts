import { NextResponse } from 'next/server';
import { requireUser, isSessionUser } from '@/lib/adminAuth';
import { connectMongoDB } from '@/lib/mongodb';
import User from '@/models/user';
import Notification from '@/models/notification';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  const sessionUser = await requireUser();
  if (!isSessionUser(sessionUser)) return sessionUser;
  if (!sessionUser.email) return NextResponse.json({ ok: false }, { status: 401 });

  await connectMongoDB();
  const user = await User.findOne({ email: sessionUser.email }).select('_id');
  if (!user) return NextResponse.json({ ok: false }, { status: 404 });

  await Notification.deleteMany({ userId: user._id });
  return NextResponse.json({ ok: true, message: 'Cleared' });
}
