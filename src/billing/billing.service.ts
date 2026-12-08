import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Server, ServerDocument } from '../servers/schemas/server.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { isPremiumProduct, PLANS } from './plans';
import {
  activePasses,
  isPaidServer,
  normalizeProductId,
} from './server-access';

@Injectable()
export class BillingService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Server.name) private readonly servers: Model<ServerDocument>,
  ) {}

  /** The paid server sold under this store product id, if any. */
  private async findServerByProduct(productId: string) {
    if (!productId) return null;
    const want = normalizeProductId(productId);
    const priced = await this.servers
      .find({ productId: { $ne: null }, price: { $gt: 0 } })
      .exec();
    return (
      priced.find(
        (s) => !!s.productId && normalizeProductId(s.productId) === want,
      ) ?? null
    );
  }

  /** Unlock one paid server for a user (replaces an older pass for the same product). */
  async grantServerPass(
    userId: string,
    productId: string,
    opts: {
      source: 'revenuecat' | 'stripe' | 'admin' | 'dev';
      expiresAt?: Date | null;
    },
  ) {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const id = normalizeProductId(productId);
    user.serverPasses = (user.serverPasses ?? []).filter(
      (p) => normalizeProductId(p.productId) !== id,
    );
    user.serverPasses.push({
      productId: id,
      expiresAt: opts.expiresAt ?? null,
      source: opts.source,
      grantedAt: new Date(),
    });
    await user.save();
    return this.toEntitlement(user);
  }

  async revokeServerPass(userId: string, productId: string) {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const id = normalizeProductId(productId);
    user.serverPasses = (user.serverPasses ?? []).filter(
      (p) => normalizeProductId(p.productId) !== id,
    );
    await user.save();
    return this.toEntitlement(user);
  }

  /** Admin helper: unlock a paid server by its server id (for testing without a store purchase). */
  async adminGrantServer(userId: string, serverId: string, days?: number) {
    const server = await this.servers.findById(serverId).exec();
    if (!server) {
      throw new NotFoundException('Server not found');
    }
    if (!isPaidServer(server) || !server.productId) {
      throw new BadRequestException(
        'This server has no price and product ID — it is already free',
      );
    }
    let expiresAt: Date | null = null;
    if (days && days > 0) {
      expiresAt = new Date(Date.now() + days * 86_400_000);
    }
    return this.grantServerPass(userId, server.productId, {
      source: 'admin',
      expiresAt,
    });
  }

  async adminRevokeServer(userId: string, serverId: string) {
    const server = await this.servers.findById(serverId).exec();
    if (!server?.productId) {
      throw new NotFoundException('Server or its product ID not found');
    }
    return this.revokeServerPass(userId, server.productId);
  }

  listPlans() {
    return {
      free: PLANS.free,
      premium: [PLANS.premium_monthly, PLANS.premium_yearly],
      revenueCat: {
        entitlementId: 'premium',
        offeringHint: 'default',
      },
    };
  }

  async linkRevenueCatUser(userId: string, appUserId: string) {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    user.revenueCatAppUserId = appUserId;
    await user.save();
    return {
      ok: true,
      userId: user.id as string,
      revenueCatAppUserId: appUserId,
    };
  }

  async grantPremium(
    userId: string,
    opts: {
      source: User['subscriptionSource'];
      days?: number;
      externalId?: string;
    },
  ) {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const days = opts.days ?? 30;
    const expires = new Date();
    expires.setDate(expires.getDate() + days);

    user.plan = 'premium';
    user.maxDevices = 5;
    user.subscriptionExpiresAt = expires;
    user.subscriptionSource = opts.source ?? 'admin';
    if (opts.externalId && opts.source === 'revenuecat') {
      user.revenueCatAppUserId = opts.externalId;
    }
    if (opts.externalId && opts.source === 'stripe') {
      user.stripeCustomerId = opts.externalId;
    }
    await user.save();
    return this.toEntitlement(user);
  }

  async revokePremium(userId: string) {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    user.plan = 'free';
    user.maxDevices = 1;
    user.subscriptionExpiresAt = undefined;
    user.subscriptionSource = 'none';
    await user.save();
    return this.toEntitlement(user);
  }

  async handleRevenueCatEvent(body: Record<string, unknown>) {
    const event = (body.event ?? body) as Record<string, unknown>;
    const appUserId = String(event.app_user_id ?? event.appUserId ?? '');
    const type = String(event.type ?? body.type ?? '');
    const productId = String(
      event.product_id ?? event.productId ?? body.product_id ?? '',
    );

    if (!appUserId) {
      return { ok: false, reason: 'missing app_user_id' };
    }

    let user =
      (await this.users.findOne({ revenueCatAppUserId: appUserId }).exec()) ||
      (await this.users.findOne({ email: appUserId.toLowerCase() }).exec());

    if (!user && /^[a-f\d]{24}$/i.test(appUserId)) {
      user = await this.users.findById(appUserId).exec();
    }

    if (!user) {
      return { ok: false, reason: 'user_not_found' };
    }

    // Purchase of a single paid server (its productId is set in the admin dashboard).
    const serverProduct = await this.findServerByProduct(productId);
    if (serverProduct) {
      return this.handleServerPassEvent(user, type, event, productId);
    }

    const premiumEvent = [
      'INITIAL_PURCHASE',
      'RENEWAL',
      'UNCANCELLATION',
      'PRODUCT_CHANGE',
      'NON_RENEWING_PURCHASE',
    ].includes(type.toUpperCase());

    const expireEvent = ['EXPIRATION', 'CANCELLATION'].includes(
      type.toUpperCase(),
    );

    if (premiumEvent && (isPremiumProduct(productId) || !productId)) {
      await this.grantPremium(user.id as string, {
        source: 'revenuecat',
        days: 31,
        externalId: appUserId,
      });
      return { ok: true, plan: 'premium' };
    }

    // Only a premium product's expiry ends Premium (not some other product).
    if (expireEvent && (isPremiumProduct(productId) || !productId)) {
      await this.revokePremium(user.id as string);
      return { ok: true, plan: 'free' };
    }

    return { ok: true, ignored: true, type };
  }

  private async handleServerPassEvent(
    user: UserDocument,
    type: string,
    event: Record<string, unknown>,
    productId: string,
  ) {
    const t = type.toUpperCase();
    const grant = [
      'INITIAL_PURCHASE',
      'RENEWAL',
      'UNCANCELLATION',
      'PRODUCT_CHANGE',
      'NON_RENEWING_PURCHASE',
    ].includes(t);
    // CANCELLATION alone only turns off auto-renew; access ends at EXPIRATION.
    // A refund arrives as CANCELLATION with cancel_reason CUSTOMER_SUPPORT.
    const refunded =
      t === 'CANCELLATION' &&
      (typeof event.cancel_reason === 'string'
        ? event.cancel_reason
        : ''
      ).toUpperCase() === 'CUSTOMER_SUPPORT';

    if (grant) {
      const ms = Number(event.expiration_at_ms);
      await this.grantServerPass(user.id as string, productId, {
        source: 'revenuecat',
        expiresAt: Number.isFinite(ms) && ms > 0 ? new Date(ms) : null,
      });
      return { ok: true, serverPass: normalizeProductId(productId) };
    }
    if (t === 'EXPIRATION' || refunded) {
      await this.revokeServerPass(user.id as string, productId);
      return { ok: true, serverPassRemoved: normalizeProductId(productId) };
    }
    return { ok: true, ignored: true, type };
  }

  async handleStripeEvent(body: Record<string, unknown>) {
    const type = String(body.type ?? '');
    const data = (body.data as { object?: Record<string, unknown> })?.object;
    const customerId = String(data?.customer ?? '');
    const email = String(
      (data?.customer_email as string) || (data?.receipt_email as string) || '',
    );

    let user: UserDocument | null = null;
    if (customerId) {
      user = await this.users.findOne({ stripeCustomerId: customerId }).exec();
    }
    if (!user && email) {
      user = await this.users.findOne({ email: email.toLowerCase() }).exec();
    }
    if (!user) {
      return { ok: false, reason: 'user_not_found' };
    }

    if (
      type === 'customer.subscription.created' ||
      type === 'customer.subscription.updated' ||
      type === 'checkout.session.completed' ||
      type === 'invoice.paid'
    ) {
      if (customerId) {
        user.stripeCustomerId = customerId;
      }
      await this.grantPremium(user.id as string, {
        source: 'stripe',
        days: 31,
        externalId: customerId || undefined,
      });
      return { ok: true, plan: 'premium' };
    }

    if (
      type === 'customer.subscription.deleted' ||
      type === 'invoice.payment_failed'
    ) {
      await this.revokePremium(user.id as string);
      return { ok: true, plan: 'free' };
    }

    return { ok: true, ignored: true, type };
  }

  async entitlementFor(user: UserDocument) {
    if (
      user.plan === 'premium' &&
      user.subscriptionExpiresAt &&
      user.subscriptionExpiresAt.getTime() < Date.now()
    ) {
      return this.revokePremium(user.id as string);
    }
    return this.toEntitlement(user);
  }

  async countPremium() {
    return this.users.countDocuments({ plan: 'premium' });
  }

  private toEntitlement(user: UserDocument) {
    const premium = user.plan === 'premium';
    return {
      plan: user.plan,
      maxDevices: user.maxDevices,
      subscriptionExpiresAt: user.subscriptionExpiresAt ?? null,
      subscriptionSource: user.subscriptionSource ?? 'none',
      /** Paid servers this user has unlocked (by store productId). */
      serverPasses: activePasses(user.serverPasses).map((p) => ({
        productId: p.productId,
        expiresAt: p.expiresAt ?? null,
        source: p.source,
      })),
      features: {
        ads: !premium,
        allLocations: premium,
        multiHop: premium,
        sessionMinutes: premium ? null : PLANS.free.sessionMinutes,
        splitTunneling: true,
        killSwitch: true,
      },
    };
  }
}
