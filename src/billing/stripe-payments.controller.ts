import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { UserDocument } from '../users/schemas/user.schema';
import {
  InitiateServerPaymentDto,
  VerifyServerPaymentDto,
} from './dto/stripe-payments.dto';
import { StripePaymentsService } from './stripe-payments.service';

/** Website card payments for paid servers (Stripe PaymentIntents). */
@Controller()
export class StripePaymentsController {
  constructor(private readonly payments: StripePaymentsService) {}

  /** Extension → "Buy": returns the website pay-page link. */
  @UseGuards(JwtAuthGuard)
  @Post('billing/stripe/initiate')
  initiate(
    @Req() req: Request & { user: UserDocument },
    @Body() dto: InitiateServerPaymentDto,
  ) {
    return this.payments.initiate(req.user, dto.serverId);
  }

  /** Website pay page: what is being bought + Stripe client secret. */
  @Get('billing/stripe/purchase/:token')
  purchase(@Param('token') token: string) {
    return this.payments.getForPayPage(token);
  }

  /** Website, after Stripe confirms: backend checks with Stripe, then unlocks. */
  @Post('billing/stripe/verify')
  @HttpCode(200)
  verify(@Body() dto: VerifyServerPaymentDto) {
    return this.payments.verify(dto.token);
  }

  /** Stripe → backend backup (payment_intent.succeeded), signature-checked. */
  @Post('webhooks/stripe-payments')
  @HttpCode(200)
  webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    return this.payments.handleWebhook(req.rawBody, signature);
  }
}
