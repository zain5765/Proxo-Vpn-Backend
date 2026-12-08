import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ServerDocument = HydratedDocument<Server>;

@Schema({ timestamps: true })
export class Server {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  countryCode!: string;

  @Prop({ required: true })
  city!: string;

  @Prop({ required: true, index: true })
  region!: string;

  @Prop({ required: true })
  endpointHost!: string;

  @Prop({ default: 51820 })
  endpointPort!: number;

  /** Optional obfuscated / stealth listener (host:port). */
  @Prop()
  stealthEndpoint?: string;

  @Prop({ required: true })
  publicKey!: string;

  @Prop()
  agentBaseUrl?: string;

  @Prop({ default: 0, min: 0, max: 100 })
  loadPercent!: number;

  @Prop({ default: false })
  premiumOnly!: boolean;

  /**
   * Price to unlock this node (display / reference). null = no per-node price.
   * The real charge happens in Google Play / App Store via `productId`.
   */
  @Prop({ type: Number, default: null, min: 0 })
  price!: number | null;

  @Prop({ default: 'USD' })
  currency!: string;

  /** Store / RevenueCat product id that unlocks this node. */
  @Prop({ type: String, default: null })
  productId!: string | null;

  /** Free users can use this node by watching an ad. */
  @Prop({ default: false })
  adSupported!: boolean;

  /** Minutes of access one watched ad gives on this node. */
  @Prop({ default: 60, min: 1 })
  adUnlockMinutes!: number;

  @Prop({ type: [String], default: [] })
  tags!: string[];

  @Prop({
    default: 'online',
    enum: ['online', 'degraded', 'offline'],
  })
  status!: 'online' | 'degraded' | 'offline';

  @Prop({ default: true })
  active!: boolean;
}

export const ServerSchema = SchemaFactory.createForClass(Server);
