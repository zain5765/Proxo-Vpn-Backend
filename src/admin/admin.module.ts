import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BillingModule } from '../billing/billing.module';
import { ServersModule } from '../servers/servers.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { Device, DeviceSchema } from '../users/schemas/device.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { AdminUsersService } from './admin-users.service';
import { AdminController } from './admin.controller';
import { AdminGuard } from './admin.guard';

@Module({
  imports: [
    ServersModule,
    BillingModule,
    TelemetryModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Device.name, schema: DeviceSchema },
    ]),
  ],
  controllers: [AdminController],
  providers: [AdminGuard, AdminUsersService],
})
export class AdminModule {}
