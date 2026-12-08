import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'crypto';
import { Model } from 'mongoose';
import Stripe from 'stripe';
import { Server, ServerDocument } from '../servers/schemas/server.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { BillingService } from './billing.service';
import {
  ServerPurchase,
  ServerPurchaseDocument,
} from './schemas/server-purchase.schema';
import {
  activePasses,
  canUseServer,
  normalizeProductId,
} from './server-access';

/** Currencies Stripe charges in whole units (no cents). */
const ZERO_DECIMAL = new Set([
  'bif',
  'clp',
  'djf',
  'gnf',
  'jpy',
  'kmf',
  'krw',
  'mga',
  'pyg',
  'rwf',
  'ugx',
  'vnd',
  'vuv',
  'xaf',
  'xof',
  'xpf',
]);

const PAY_LINK_HOURS = 24;

/**
 * Buy a paid server on the website with Stripe — same flow as the ARLSP Mall:
 *   1. initiate  → backend creates a PaymentIntent, returns the pay-page link (/pay#<token>)
 *   2. website   → shows Stripe's card form with the PaymentIntent client secret
 *   3. verify    → backend asks Stripe if it succeeded, then unlocks the server
 * The Stripe webhook (payment_intent.succeeded) does step 3 as a backup in case
 * the user closes the page before verify runs.
 */
@Injectable()
export class StripePaymentsService {
  private readonly log = new Logger(StripePaymentsService.name);
  private client: Stripe | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
    @InjectModel(ServerPurchase.name)
    private readonly purchases: Model<ServerPurchaseDocument>,
    @InjectModel(Server.name) private readonly servers: Model<ServerDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
  ) {}

  private stripe(): Stripe {
    const key = this.config.get<string>('STRIPE_SECRET_KEY');
    if (!key) {
      throw new ServiceUnavailableException(
        'Card payments are not set up yet (STRIPE_SECRET_KEY missing)',
      );
    }
    this.client ??= new Stripe(key);
    return this.client;
  }

  private passDays() {
    const n = Number(this.config.get('STRIPE_SERVER_PASS_DAYS') ?? 30);
    return Number.isInteger(n) && n > 0 ? n : 30;
  }

  private webBaseUrl() {
    return (
      this.config.get<string>('WEB_BASE_URL') ?? 'https://www.waylinkvpn.com'
    ).replace(/\/$/, '');
  }

  private toMinorUnits(price: number, currency: string) {
    return ZERO_DECIMAL.has(currency)
      ? Math.round(price)
      : Math.round(price * 100);
  }

  /** Step 1 — called by the extension (signed in) when the user taps Buy. */
  async initiate(user: UserDocument, serverId: string) {
    if (user.banned) {
      throw new BadRequestException('Account is banned');
    }
    const server = await this.servers.findById(serverId).exec();
    if (!server || !server.active) {
      throw new NotFoundException('Server not found');
    }
    if (
      !server.productId ||
      !(typeof server.price === 'number' && server.price > 0)
    ) {
      throw new BadRequestException('This server is free — nothing to buy');
    }
    if (canUseServer(user, server)) {
      throw new ConflictException({
        statusCode: 409,
        code: 'ALREADY_UNLOCKED',
        message: 'You can already use this server',
      });
    }

    const currency = (server.currency || 'USD').toLowerCase();
    const amount = this.toMinorUnits(server.price, currency);
    const token = randomBytes(24).toString('hex');
    const passDays = this.passDays();

    const intent = await this.stripe().paymentIntents.create(
      {
        amount,
        currency,
        automatic_payment_methods: { enabled: true },
        description: `WayLink VPN — ${server.name} (${passDays} days)`,
        metadata: {
          kind: 'server_pass',
          purchaseToken: token,
          userId: user.id,
          serverId: server.id,
          productId: normalizeProductId(server.productId),
        },
      },
      { idempotencyKey: `server-pass-${token}` },
    );

    await this.purchases.create({
      token,
      userId: user._id,
      serverId: server.id,
      productId: normalizeProductId(server.productId),
      serverName: server.name,
      countryCode: server.countryCode,
      city: server.city,
      amount,
      currency,
      passDays,
      paymentIntentId: intent.id,
      expiresAt: new Date(Date.now() + PAY_LINK_HOURS * 3_600_000),
    });

    return {
      token,
      // After "#" so the token never reaches a web server or its logs.
      payUrl: `${this.webBaseUrl()}/pay#${token}`,
      amount,
      currency,
      passDays,
    };
  }

  /** Step 2 — the website pay page loads this (public; the token is the secret). */
  async getForPayPage(token: string) {
    const p = await this.findPurchase(token);
    const pending = p.status === 'pending';
    if (pending && p.expiresAt.getTime() < Date.now()) {
      throw new GoneException('This payment link has expired');
    }
    let clientSecret: string | null = null;
    if (pending) {
      const intent = await this.stripe().paymentIntents.retrieve(
        p.paymentIntentId,
      );
      clientSecret = intent.client_secret;
    }
    return {
      status: p.status,
      server: {
        name: p.serverName,
        countryCode: p.countryCode ?? null,
        city: p.city ?? null,
      },
      amount: p.amount,
      currency: p.currency,
      passDays: p.passDays,
      clientSecret,
      publishableKey: this.config.get<string>('STRIPE_PUBLISHABLE_KEY') ?? null,
    };
  }

  /** Step 3 — the website calls this after Stripe confirms on the page. */
  async verify(token: string) {
    const p = await this.findPurchase(token);
    if (p.status === 'paid') {
      return { status: 'paid' as const };
    }
    const intent = await this.stripe().paymentIntents.retrieve(
      p.paymentIntentId,
    );
    return { status: await this.fulfill(p, intent) };
  }

  /** Backup for step 3 — Stripe → backend, signature-checked. */
  async handleWebhook(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ) {
    const secret = this.config.get<string>('STRIPE_PAYMENTS_WEBHOOK_SECRET');
    if (!secret) {
      throw new ServiceUnavailableException('Stripe webhook secret not set');
    }
    if (!rawBody || !signature) {
      throw new BadRequestException('Missing Stripe signature');
    }
    let event: Stripe.Event;
    try {
      event = this.stripe().webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      throw new BadRequestException('Invalid Stripe signature');
    }

    if (
      event.type !== 'payment_intent.succeeded' &&
      event.type !== 'payment_intent.payment_failed'
    ) {
      return { received: true, ignored: event.type };
    }
    const intent = event.data.object;
    if (intent.metadata?.kind !== 'server_pass') {
      return { received: true, ignored: 'not a server pass' };
    }
    const p = await this.purchases
      .findOne({ paymentIntentId: intent.id })
      .exec();
    if (!p) {
      return { received: true, ignored: 'unknown purchase' };
    }
    return { received: true, status: await this.fulfill(p, intent) };
  }

  private async findPurchase(token: string) {
    if (!/^[a-f0-9]{48}$/.test(token)) {
      throw new NotFoundException('Payment not found');
    }
    const p = await this.purchases.findOne({ token }).exec();
    if (!p) {
      throw new NotFoundException('Payment not found');
    }
    return p;
  }

  /**
   * Unlock the server once Stripe says the money arrived. Safe to call twice
   * (verify + webhook): only the first call that flips pending → paid grants.
   */
  private async fulfill(
    p: ServerPurchaseDocument,
    intent: Stripe.PaymentIntent,
  ): Promise<'pending' | 'paid' | 'failed'> {
    const matches =
      intent.id === p.paymentIntentId &&
      intent.amount_received === p.amount &&
      intent.currency === p.currency &&
      intent.metadata?.purchaseToken === p.token;

    if (intent.status !== 'succeeded') {
      if (intent.status === 'canceled') {
        await this.purchases
          .updateOne({ _id: p._id, status: 'pending' }, { status: 'failed' })
          .exec();
        return 'failed';
      }
      return p.status === 'paid' ? 'paid' : 'pending';
    }
    if (!matches) {
      this.log.error(
        `PaymentIntent ${intent.id} does not match purchase ${p.id}`,
      );
      return 'failed';
    }

    const claimed = await this.purchases
      .findOneAndUpdate(
        { _id: p._id, status: { $ne: 'paid' } },
        { status: 'paid', paidAt: new Date() },
      )
      .exec();
    if (!claimed) {
      return 'paid'; // already unlocked by the other path
    }

    // Buying again while still unlocked adds the days on top.
    const user = await this.users.findById(p.userId).exec();
    const current = user
      ? activePasses(user.serverPasses).find(
          (x) => normalizeProductId(x.productId) === p.productId,
        )
      : undefined;
    const from =
      current?.expiresAt && current.expiresAt.getTime() > Date.now()
        ? current.expiresAt.getTime()
        : Date.now();

    await this.billing.grantServerPass(String(p.userId), p.productId, {
      source: 'stripe',
      expiresAt: new Date(from + p.passDays * 86_400_000),
    });
    this.log.log(`Server pass ${p.productId} granted to ${String(p.userId)}`);
    return 'paid';
  }
}
