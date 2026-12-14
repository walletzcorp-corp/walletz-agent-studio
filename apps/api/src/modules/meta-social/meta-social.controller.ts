import {
  Controller, Get, Post, Delete, Patch, Param, Body, Query, Headers,
  Req, HttpCode, UseGuards, Logger,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RbacGuard } from '../../shared/rbac/rbac.guard';
import { Roles } from '../../shared/rbac/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/auth.service';
import { MetaSocialService } from './meta-social.service';
import { ConnectMetaSocialDto, SetMetaSocialAgentDto } from './dto/meta-social.dto';

@ApiTags('meta-social')
@Controller()
export class MetaSocialController {
  private readonly logger = new Logger(MetaSocialController.name);

  constructor(private readonly service: MetaSocialService) {}

  // ─── Instagram Webhook (public) ───────────────────────────────────────────

  @Get('webhook/instagram')
  @HttpCode(200)
  @ApiOperation({ summary: 'Instagram webhook verification challenge' })
  verifyInstagram(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ): string {
    return this.service.verifyChallenge('instagram', mode, token, challenge);
  }

  @Post('webhook/instagram')
  @HttpCode(200)
  @ApiOperation({ summary: 'Instagram inbound message webhook' })
  async receiveInstagram(
    @Body() payload: unknown,
    @Headers('x-hub-signature-256') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ status: string }> {
    await this.service.handleWebhook('instagram', req.rawBody ?? Buffer.alloc(0), signature ?? '', payload);
    return { status: 'ok' };
  }

  // ─── Facebook Messenger Webhook (public) ──────────────────────────────────

  @Get('webhook/facebook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Facebook Messenger webhook verification challenge' })
  verifyFacebook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ): string {
    return this.service.verifyChallenge('facebook', mode, token, challenge);
  }

  @Post('webhook/facebook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Facebook Messenger inbound message webhook' })
  async receiveFacebook(
    @Body() payload: unknown,
    @Headers('x-hub-signature-256') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ status: string }> {
    await this.service.handleWebhook('facebook', req.rawBody ?? Buffer.alloc(0), signature ?? '', payload);
    return { status: 'ok' };
  }

  // ─── OAuth Callback (public) ──────────────────────────────────────────────

  @Get('oauth/meta/callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Meta OAuth callback — exchanges code for token and returns account info' })
  async oauthCallback(
    @Query('code') code: string,
    @Query('redirect_uri') redirectUri: string,
  ): Promise<object> {
    return this.service.exchangeCodeForToken(code, redirectUri);
  }

  // ─── Account Management (authenticated) ──────────────────────────────────

  @Get('tenants/:tenantId/instagram/accounts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('viewer')
  @ApiOperation({ summary: 'List Instagram accounts for tenant' })
  listInstagram(@Param('tenantId') tenantId: string) {
    return this.service.listAccounts(tenantId, 'instagram');
  }

  @Post('tenants/:tenantId/instagram/accounts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Connect Instagram account (saves token from OAuth callback)' })
  connectInstagram(
    @Param('tenantId') tenantId: string,
    @Body() dto: ConnectMetaSocialDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.saveAccount(tenantId, { ...dto, channel: 'instagram' }, user.sub);
  }

  @Patch('tenants/:tenantId/instagram/accounts/:accountId/agent')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Set the agent that responds on this Instagram account' })
  setInstagramAgent(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @Body() dto: SetMetaSocialAgentDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.setAgent(tenantId, accountId, dto, user.sub);
  }

  @Delete('tenants/:tenantId/instagram/accounts/:accountId')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Disconnect Instagram account' })
  async disconnectInstagram(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.service.disconnectAccount(tenantId, accountId, user.sub);
  }

  @Get('tenants/:tenantId/facebook/accounts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('viewer')
  @ApiOperation({ summary: 'List Facebook Pages for tenant' })
  listFacebook(@Param('tenantId') tenantId: string) {
    return this.service.listAccounts(tenantId, 'facebook');
  }

  @Post('tenants/:tenantId/facebook/accounts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Connect Facebook Page (saves token from OAuth callback)' })
  connectFacebook(
    @Param('tenantId') tenantId: string,
    @Body() dto: ConnectMetaSocialDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.saveAccount(tenantId, { ...dto, channel: 'facebook' }, user.sub);
  }

  @Patch('tenants/:tenantId/facebook/accounts/:accountId/agent')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Set the agent that responds on this Facebook Page' })
  setFacebookAgent(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @Body() dto: SetMetaSocialAgentDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.setAgent(tenantId, accountId, dto, user.sub);
  }

  @Delete('tenants/:tenantId/facebook/accounts/:accountId')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Disconnect Facebook Page' })
  async disconnectFacebook(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.service.disconnectAccount(tenantId, accountId, user.sub);
  }
}
