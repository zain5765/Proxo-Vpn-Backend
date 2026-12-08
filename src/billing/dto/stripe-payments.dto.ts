import { IsMongoId, Matches } from 'class-validator';

export class InitiateServerPaymentDto {
  @IsMongoId()
  serverId!: string;
}

export class VerifyServerPaymentDto {
  @Matches(/^[a-f0-9]{48}$/)
  token!: string;
}
