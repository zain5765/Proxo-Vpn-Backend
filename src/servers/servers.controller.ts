import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { canUseServer } from '../billing/server-access';
import { UserDocument } from '../users/schemas/user.schema';
import { ServersService } from './servers.service';

@Controller('servers')
export class ServersController {
  constructor(private readonly servers: ServersService) {}

  @Get()
  listPublic() {
    return this.servers.listPublic(false);
  }

  /** Servers for the signed-in user; `locked: true` = paid server they haven't unlocked. */
  @UseGuards(JwtAuthGuard)
  @Get('available')
  async listForUser(@Req() req: Request & { user: UserDocument }) {
    const includePremium = req.user.plan === 'premium';
    const list = await this.servers.listPublic(includePremium);
    return list.map((s) => ({ ...s, locked: !canUseServer(req.user, s) }));
  }

  @UseGuards(JwtAuthGuard)
  @Get('smart')
  smart(@Req() req: Request & { user: UserDocument }) {
    const includePremium = req.user.plan === 'premium';
    // Quick-connect only picks servers the user can actually use.
    return this.servers.smartPick(includePremium, (s) =>
      canUseServer(req.user, s),
    );
  }
}
