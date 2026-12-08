import { IsInt, IsMongoId, IsOptional, Max, Min } from 'class-validator';

export class GrantServerPassDto {
  @IsMongoId()
  serverId!: string;

  /** Omit = never expires. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  days?: number;
}
