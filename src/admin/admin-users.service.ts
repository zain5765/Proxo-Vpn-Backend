import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Device, DeviceDocument } from '../users/schemas/device.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { activePasses } from '../billing/server-access';

/** Guest accounts are created per device with this email pattern (see auth.service guest()). */
const GUEST_EMAIL = /^guest-.*@proxovpn\.local$/i;

export type UserListQuery = {
  search?: string;
  plan?: 'free' | 'premium';
  kind?: 'guest' | 'registered';
  page?: number;
  limit?: number;
};

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class AdminUsersService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Device.name) private readonly devices: Model<DeviceDocument>,
  ) {}

  async list(q: UserListQuery) {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.floor(q.limit ?? 25)));

    const and: Record<string, unknown>[] = [];
    if (q.plan) and.push({ plan: q.plan });
    if (q.kind === 'guest') and.push({ email: GUEST_EMAIL });
    if (q.kind === 'registered') and.push({ email: { $not: GUEST_EMAIL } });
    if (q.search?.trim()) {
      const rx = new RegExp(escapeRegex(q.search.trim()), 'i');
      and.push({ $or: [{ email: rx }, { displayName: rx }] });
    }
    const filter = and.length ? { $and: and } : {};

    const [total, rows] = await Promise.all([
      this.users.countDocuments(filter),
      this.users
        .find(filter)
        .select({ passwordHash: 0 })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<Array<User & { _id: Types.ObjectId; createdAt?: Date }>>()
        .exec(),
    ]);

    // Device count + latest activity per user on this page.
    const ids = rows.map((u) => u._id);
    const deviceAgg = await this.devices.aggregate<{
      _id: Types.ObjectId;
      count: number;
      lastSeenAt: Date | null;
      platforms: string[];
    }>([
      { $match: { userId: { $in: ids } } },
      {
        $group: {
          _id: '$userId',
          count: { $sum: 1 },
          lastSeenAt: { $max: '$lastSeenAt' },
          platforms: { $addToSet: '$platform' },
        },
      },
    ]);
    const byUser = new Map(deviceAgg.map((d) => [String(d._id), d]));

    return {
      total,
      page,
      limit,
      items: rows.map((u) => {
        const d = byUser.get(String(u._id));
        return {
          id: String(u._id),
          email: u.email,
          displayName: u.displayName ?? null,
          guest: GUEST_EMAIL.test(u.email),
          plan: u.plan,
          subscriptionSource: u.subscriptionSource ?? 'none',
          subscriptionExpiresAt: u.subscriptionExpiresAt ?? null,
          banned: !!u.banned,
          serverPasses: activePasses(u.serverPasses).map((p) => ({
            productId: p.productId,
            expiresAt: p.expiresAt ?? null,
            source: p.source,
          })),
          createdAt: u.createdAt ?? null,
          devices: d?.count ?? 0,
          platforms: (d?.platforms ?? []).filter(Boolean),
          lastSeenAt: d?.lastSeenAt ?? null,
        };
      }),
    };
  }

  async summary() {
    const DAY = 24 * 60 * 60 * 1000;
    const [
      total,
      guests,
      premium,
      banned,
      newLast7d,
      sourceAgg,
      activeUserIds,
    ] = await Promise.all([
      this.users.countDocuments(),
      this.users.countDocuments({ email: GUEST_EMAIL }),
      this.users.countDocuments({ plan: 'premium' }),
      this.users.countDocuments({ banned: true }),
      this.users.countDocuments({
        createdAt: { $gte: new Date(Date.now() - 7 * DAY) },
      } as Record<string, unknown>),
      this.users.aggregate<{ _id: string | null; count: number }>([
        { $match: { plan: 'premium' } },
        { $group: { _id: '$subscriptionSource', count: { $sum: 1 } } },
      ]),
      this.devices.distinct('userId', {
        lastSeenAt: { $gte: new Date(Date.now() - DAY) },
      }),
    ]);

    return {
      total,
      guests,
      registered: total - guests,
      premium,
      banned,
      newLast7d,
      activeLast24h: activeUserIds.length,
      premiumBySource: Object.fromEntries(
        sourceAgg.map((s) => [s._id ?? 'none', s.count]),
      ) as Record<string, number>,
    };
  }

  async setBanned(id: string, banned: boolean) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('User not found');
    const updated = await this.users
      .findByIdAndUpdate(id, { $set: { banned } }, { new: true })
      .select({ _id: 1, banned: 1 })
      .lean()
      .exec();
    if (!updated) throw new NotFoundException('User not found');
    return { id: String(updated._id), banned: !!updated.banned };
  }
}
