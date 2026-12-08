import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { BillingService } from '../billing/billing.service';
import { UpsertServerDto } from '../servers/dto/server.dto';
import { ServersService } from '../servers/servers.service';
import { TelemetryService } from '../telemetry/telemetry.service';
import { AdminUsersService } from './admin-users.service';
import { AdminGuard } from './admin.guard';
import { GrantServerPassDto } from './dto/grant-server-pass.dto';
import { SetBannedDto } from './dto/set-banned.dto';

@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly servers: ServersService,
    private readonly billing: BillingService,
    private readonly telemetry: TelemetryService,
    private readonly adminUsers: AdminUsersService,
  ) {}

  @Get('users')
  listUsers(
    @Query('search') search?: string,
    @Query('plan') plan?: string,
    @Query('kind') kind?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminUsers.list({
      search,
      plan: plan === 'free' || plan === 'premium' ? plan : undefined,
      kind: kind === 'guest' || kind === 'registered' ? kind : undefined,
      page: page ? Number(page) || 1 : 1,
      limit: limit ? Number(limit) || 25 : 25,
    });
  }

  @Get('users/summary')
  usersSummary() {
    return this.adminUsers.summary();
  }

  @Patch('users/:id')
  setUserBanned(@Param('id') id: string, @Body() dto: SetBannedDto) {
    return this.adminUsers.setBanned(id, dto.banned);
  }

  /** Unlock a paid server for a user without a store purchase (testing / support). */
  @Post('users/:id/server-passes')
  grantServerPass(@Param('id') id: string, @Body() dto: GrantServerPassDto) {
    return this.billing.adminGrantServer(id, dto.serverId, dto.days);
  }

  @Delete('users/:id/server-passes/:serverId')
  revokeServerPass(
    @Param('id') id: string,
    @Param('serverId') serverId: string,
  ) {
    return this.billing.adminRevokeServer(id, serverId);
  }

  @Get('servers/:id/stats')
  serverStats(@Param('id') id: string) {
    return this.telemetry.serverStats(id);
  }

  @Get('overview')
  async overview() {
    const health = await this.servers.refreshHealth();
    const premiumUsers = await this.billing.countPremium();
    const metrics = await this.telemetry.recentSummary();
    return {
      activeServers: health.activeServers,
      peersTotal: health.peersTotal,
      premiumUsers,
      servers: health.servers,
      metrics,
    };
  }

  @Get('servers')
  listServers() {
    return this.servers.listAdmin();
  }

  @Post('servers')
  createServer(@Body() dto: UpsertServerDto) {
    return this.servers.create(dto);
  }

  @Patch('servers/:id')
  updateServer(@Param('id') id: string, @Body() dto: Partial<UpsertServerDto>) {
    return this.servers.update(id, dto);
  }

  @Delete('servers/:id')
  deleteServer(@Param('id') id: string) {
    return this.servers.remove(id);
  }

  @Post('servers/refresh-health')
  refresh() {
    return this.servers.refreshHealth();
  }
}
