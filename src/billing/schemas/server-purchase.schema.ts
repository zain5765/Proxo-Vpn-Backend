import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ServerPurchaseDocument = HydratedDocument<ServerPurchase>;

/**
 * One attempt to buy a paid server on the website (Stripe).
 * `token` is the unguessable id in the pay-page URL (/pay#<token>) — it is the
 * only thing the website needs, so the website never sees the user's login token.
 */
@Schema({ timestamps: true })
export class ServerPurchase {
  @Prop({ required: true, unique: true, index: true })
  token!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ required: true })
  serverId!: string;

  @Prop({ required: true })
  productId!: string;

  /** Snapshot for the pay page and receipts (server may be renamed later). */
  @Prop({ required: true })
  serverName!: string;

  @Prop()
  countryCode?: string;

  @Prop()
  city?: string;

  /** Amount in the currency's smallest unit (cents), as charged by Stripe. */
  @Prop({ required: true })
  amount!: number;

  /** Lowercase ISO code, e.g. "usd". */
  @Prop({ required: true })
  currency!: string;

  /** How long the unlock lasts once paid. */
  @Prop({ required: true })
  passDays!: number;

  @Prop({ required: true, index: true })
  paymentIntentId!: string;

  @Prop({ default: 'pending', enum: ['pending', 'paid', 'failed'] })
  status!: 'pending' | 'paid' | 'failed';

  @Prop({ type: Date, default: null })
  paidAt!: Date | null;

  /** Pay page link stops working after this. */
  @Prop({ required: true })
  expiresAt!: Date;
}

export const ServerPurchaseSchema =
  SchemaFactory.createForClass(ServerPurchase);
