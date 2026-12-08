import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

/** A bought unlock for one paid server (matched by the server's store productId). */
@Schema({ _id: false })
export class ServerPass {
  @Prop({ required: true })
  productId!: string;

  /** null = never expires (one-time purchase). */
  @Prop({ type: Date, default: null })
  expiresAt!: Date | null;

  @Prop({ default: 'revenuecat' })
  source!: 'revenuecat' | 'stripe' | 'admin' | 'dev';

  @Prop({ type: Date, default: () => new Date() })
  grantedAt!: Date;
}

export const ServerPassSchema = SchemaFactory.createForClass(ServerPass);

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, unique: true, lowercase: true, trim: true })
  email!: string;

  @Prop({ required: true })
  passwordHash!: string;

  @Prop()
  displayName?: string;

  @Prop({ default: 'free', enum: ['free', 'premium'] })
  plan!: 'free' | 'premium';

  @Prop({ default: 1 })
  maxDevices!: number;

  @Prop({ default: false })
  banned!: boolean;

  @Prop()
  revenueCatAppUserId?: string;

  @Prop()
  stripeCustomerId?: string;

  @Prop()
  subscriptionExpiresAt?: Date;

  @Prop({ default: 'none' })
  subscriptionSource?: 'none' | 'revenuecat' | 'stripe' | 'admin' | 'dev';

  /** Paid servers this user has unlocked. */
  @Prop({ type: [ServerPassSchema], default: [] })
  serverPasses!: ServerPass[];
}

export const UserSchema = SchemaFactory.createForClass(User);
