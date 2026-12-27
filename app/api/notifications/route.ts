import { NextResponse } from 'next/server';
import { requireUser, isSessionUser } from '@/lib/adminAuth';
import { connectMongoDB } from '@/lib/mongodb';
import User from '@/models/user';
import Notification from '@/models/notification';
import FriendRelation from '@/models/friendRelation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type QueryFilter = 'unread' | 'all';

function toIdString(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && '_id' in value) {
    const nested = (value as { _id?: unknown })._id;
    return typeof nested === 'string' ? nested : nested ? String(nested) : undefined;
  }
  return String(value);
}

function buildBillHistoryHref(billId?: string) {
  return billId ? `/history?billId=${encodeURIComponent(billId)}` : undefined;
}

export async function GET(req: Request) {
  const sessionUser = await requireUser();
  if (!isSessionUser(sessionUser)) return sessionUser;
  if (!sessionUser.email) {
    return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(req.url);
  const filter = (url.searchParams.get('filter') ?? 'unread') as QueryFilter;
  // 1 to 50, default 20: in MongoDB a limit of 0 means "no limit", and NaN throws.
  const requestedLimit = Math.floor(Number(url.searchParams.get('limit') ?? 20));
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 50) : 20;

  await connectMongoDB();

  const user = await User.findOne({ email: sessionUser.email }).select('_id');
  if (!user) return NextResponse.json({ ok: false, message: 'User not found' }, { status: 404 });

  // An Admin cannot be a friend, so a friend-request notice from an Admin (stored before the
  // promotion) is left out of the list and the count; a missing role is a User. Nothing is deleted.
  // So is one from a deleted user: an erasure takes its sender away (lib/eraseAccount.ts).
  const senderIds = await Notification.distinct('fromUserId', { userId: user._id, type: 'FRIEND_REQUEST' });
  const hiddenSenders =
    senderIds.length > 0
      ? await User.find({ _id: { $in: senderIds }, $or: [{ role: 'admin' }, { deletedAt: { $ne: null } }] }).distinct('_id')
      : [];
  // null also matches a notice with no sender.
  const hideRequests = { $nor: [{ type: 'FRIEND_REQUEST' as const, fromUserId: { $in: [null, ...hiddenSenders] } }] };

  const where = { userId: user._id, ...hideRequests, ...(filter === 'unread' ? { isRead: false } : {}) };

  const [items, unreadCount] = await Promise.all([
    Notification.find(where)
      .populate('fromUserId', '_id name email')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    Notification.countDocuments({ userId: user._id, ...hideRequests, isRead: false }),
  ]);

  const [incomingRelations, acceptedRelations] = await Promise.all([
    FriendRelation.find({ addresseeId: user._id, status: 'pending' })
      .select('requesterId')
      .lean(),
    FriendRelation.find({
      status: 'accepted',
      $or: [{ requesterId: user._id }, { addresseeId: user._id }],
    })
      .select('requesterId addresseeId')
      .lean(),
  ]);

  const incomingSet = new Set(
    incomingRelations
      .map((relation) => toIdString((relation as { requesterId?: unknown }).requesterId))
      .filter((id): id is string => Boolean(id)),
  );

  const userId = String(user._id);
  const friendsSet = new Set(
    acceptedRelations
      .map((relation) => {
        const requester = String((relation as { requesterId?: unknown }).requesterId ?? '');
        const addressee = String((relation as { addresseeId?: unknown }).addresseeId ?? '');
        if (requester === userId) return addressee;
        if (addressee === userId) return requester;
        return '';
      })
      .filter((id): id is string => Boolean(id)),
  );

  const normalizedItems = items.map((item) => {
    const billId = toIdString(item.billId);
    const fromUserId = toIdString(item.fromUserId);
    const rawFriendRequestStatus =
      item.friendRequestStatus === 'pending' ||
      item.friendRequestStatus === 'accepted' ||
      item.friendRequestStatus === 'rejected'
        ? item.friendRequestStatus
        : undefined;

    const friendRequestStatus =
      item.type === 'FRIEND_REQUEST'
        ? rawFriendRequestStatus ??
          (fromUserId && incomingSet.has(fromUserId)
            ? 'pending'
            : fromUserId && friendsSet.has(fromUserId)
              ? 'accepted'
              : 'rejected')
        : undefined;

    return {
      ...item,
      _id: String(item._id),
      billId,
      fromUserId,
      friendRequestStatus,
      href: typeof item.href === 'string' && item.href.trim().length > 0 ? item.href : buildBillHistoryHref(billId),
    };
  });

  return NextResponse.json({ ok: true, items: normalizedItems, unreadCount }, { status: 200 });
}
