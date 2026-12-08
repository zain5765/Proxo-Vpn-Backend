import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Server, ServerSchema } from '../servers/schemas/server.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import {
  ServerPurchase,
  ServerPurchaseSchema,
} from './schemas/server-purchase.schema';
import { StripePaymentsController } from './stripe-payments.controller';
import { StripePaymentsService } from './stripe-payments.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Server.name, schema: ServerSchema },
      { name: ServerPurchase.name, schema: ServerPurchaseSchema },
    ]),
  ],
  controllers: [BillingController, StripePaymentsController],
  providers: [BillingService, StripePaymentsService],
  exports: [BillingService],
})
export class BillingModule {}
