import mongoose from 'mongoose';
import { NextRequest, NextResponse } from 'next/server';
import { requireUser, isSessionUser } from '@/lib/adminAuth';
import { FINDABLE } from '@/lib/findableUser';
import { connectMongoDB } from '@/lib/mongodb';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/rateLimit';
import { escapeRegex, isObjectIdString } from '@/lib/validation';
import FriendRelation from '@/models/friendRelation';
import User from '@/models/user';
import Bill from '@/models/bill';

export const dynamic = 'force-dynamic';

const MIN_QUERY_LENGTH = 2;
const MAX_RESULTS = 20;

type FriendStatus = 'none' | 'friend' | 'request-sent' | 'request-received';

/** "so***@gmail.com": enough to recognise a friend, not enough to copy. */
function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '';
  const shown = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return `${shown}***@${domain}`;
}

// Finding people to add to a bill or as a friend. A search, never a list: the
// caller gets the few accounts that match what they typed, with the email of
// anyone who is not yet a friend masked.
export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const meId = sessionUser.id;
    if (!isObjectIdString(meId)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // The people a create page offers without a search: the caller, their
    // friends, and whoever is already on a bill the caller made.
    if (req.nextUrl.searchParams.get('scope') === 'contacts') {
      await connectMongoDB();
      const me = new mongoose.Types.ObjectId(meId);

      const relations = await FriendRelation.find({
        status: 'accepted',
        $or: [{ requesterId: me }, { addresseeId: me }],
      })
        .select('requesterId addresseeId')
        .lean();
      const friendIds = relations.map((r) =>
        String(r.requesterId) === meId ? String(r.addresseeId) : String(r.requesterId),
      );

      const coIds = (await Bill.distinct('participants.userId', { createdBy: me })).map((id) => String(id));

      const ids = Array.from(new Set([meId, ...friendIds, ...coIds])).filter(isObjectIdString);
      // An Admin or a deleted user is never offered, even from an older bill or friendship.
      const people = await User.find({
        _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
        ...FINDABLE,
      })
        .select('_id name email')
        .lean();

      const friendSet = new Set(friendIds);
      const users = people
        .map((u) => {
          const id = String(u._id);
          const known = id === meId || friendSet.has(id);
          return {
            _id: id,
            name: u.name,
            email: known ? u.email : maskEmail(u.email),
            friendStatus: (friendSet.has(id) ? 'friend' : 'none') as FriendStatus,
          };
        })
        // The caller first, then everyone by name.
        .sort((a, b) => (a._id === meId ? -1 : b._id === meId ? 1 : a.name.localeCompare(b.name, 'th')));

      return NextResponse.json({ users, meId });
    }

    const q = (req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 60);
    if (q.length < MIN_QUERY_LENGTH) {
      return NextResponse.json({ users: [], minQueryLength: MIN_QUERY_LENGTH });
    }

    const limit = await consumeRateLimit(`user-search:${meId}`, RATE_LIMITS.userSearchPerUser);
    if (!limit.allowed) {
      return NextResponse.json({ error: 'ค้นหาถี่เกินไป กรุณารอสักครู่' }, { status: 429 });
    }

    await connectMongoDB();

    const me = new mongoose.Types.ObjectId(meId);
    const pattern = new RegExp(escapeRegex(q), 'i');
    // A name matches anywhere; an email only from its start, so typing
    // "gmail" does not list every account.
    const emailPattern = new RegExp(`^${escapeRegex(q)}`, 'i');

    const found = await User.find({
      _id: { $ne: me },
      ...FINDABLE,
      $or: [{ name: pattern }, { email: emailPattern }],
    })
      .select('_id name email')
      .sort({ name: 1 })
      .limit(MAX_RESULTS)
      .lean();

    const ids = found.map((u) => u._id);
    const relations = ids.length
      ? await FriendRelation.find({
          status: { $in: ['accepted', 'pending'] },
          $or: [
            { requesterId: me, addresseeId: { $in: ids } },
            { addresseeId: me, requesterId: { $in: ids } },
          ],
        })
          .select('requesterId addresseeId status')
          .lean()
      : [];

    const statusById = new Map<string, FriendStatus>();
    for (const relation of relations) {
      const requester = String(relation.requesterId);
      const addressee = String(relation.addresseeId);
      const other = requester === meId ? addressee : requester;
      statusById.set(
        other,
        relation.status === 'accepted' ? 'friend' : requester === meId ? 'request-sent' : 'request-received',
      );
    }

    const users = found.map((u) => {
      const id = String(u._id);
      const friendStatus = statusById.get(id) ?? 'none';
      return {
        _id: id,
        name: u.name,
        email: friendStatus === 'friend' ? u.email : maskEmail(u.email),
        friendStatus,
      };
    });

    return NextResponse.json({ users });
  } catch (error) {
    console.error('❌ Failed to search users:', error);
    return NextResponse.json({ error: 'ค้นหาไม่สำเร็จ' }, { status: 500 });
  }
}
