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
import { LinkedinService } from './linkedin.service';
import { ConnectLinkedinDto, SetLinkedinAgentDto, CreateLinkedinPostDto } from './dto/linkedin.dto';

@ApiTags('linkedin')
@Controller()
export class LinkedinController {
  private readonly logger = new Logger(LinkedinController.name);

  constructor(private readonly service: LinkedinService) {}

  // ─── Lead Gen Webhook (public) ────────────────────────────────────────────

  @Get('webhook/linkedin/lead-gen')
  @HttpCode(200)
  @ApiOperation({ summary: 'LinkedIn Lead Gen webhook challenge' })
  verifyLeadGen(@Query('challengeCode') challengeCode: string): { challengeCode: string } {
    return this.service.verifyLeadGenChallenge(challengeCode ?? '');
  }

  @Post('webhook/linkedin/lead-gen')
  @HttpCode(200)
  @ApiOperation({ summary: 'LinkedIn Lead Gen Form submission webhook' })
  async receiveLeadGen(
    @Body() payload: unknown,
    @Headers('x-li-signature') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ status: string }> {
    await this.service.handleLeadGenWebhook(
      req.rawBody ?? Buffer.alloc(0),
      signature ?? '',
      payload,
    );
    return { status: 'ok' };
  }

  // ─── OAuth Callback (public) ──────────────────────────────────────────────

  @Get('oauth/linkedin/callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'LinkedIn OAuth callback — exchanges code for token and returns account info' })
  async oauthCallback(
    @Query('code') code: string,
    @Query('redirect_uri') redirectUri: string,
    @Query('app_type') appType?: string,
  ): Promise<object> {
    return this.service.exchangeCodeForToken(code, redirectUri, appType ?? 'personal');
  }

  // ─── Account Management (authenticated) ───────────────────────────────────

  @Get('tenants/:tenantId/linkedin/accounts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('viewer')
  @ApiOperation({ summary: 'List LinkedIn accounts for tenant' })
  listAccounts(
    @Param('tenantId') tenantId: string,
    @Query('type') type?: 'member' | 'organization',
  ) {
    return this.service.listAccounts(tenantId, type);
  }

  @Post('tenants/:tenantId/linkedin/accounts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Connect LinkedIn account (member or organization page)' })
  connectAccount(
    @Param('tenantId') tenantId: string,
    @Body() dto: ConnectLinkedinDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.saveAccount(tenantId, dto, user.sub);
  }

  @Patch('tenants/:tenantId/linkedin/accounts/:accountId/agent')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Set the agent associated with this LinkedIn account' })
  setAgent(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @Body() dto: SetLinkedinAgentDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.setAgent(tenantId, accountId, dto, user.sub);
  }

  @Delete('tenants/:tenantId/linkedin/accounts/:accountId')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Disconnect LinkedIn account' })
  async disconnectAccount(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.service.disconnectAccount(tenantId, accountId, user.sub);
  }

  // ─── Posting ──────────────────────────────────────────────────────────────

  @Post('tenants/:tenantId/linkedin/accounts/:accountId/posts')
  @UseGuards(JwtAuthGuard, RbacGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Create a LinkedIn post on behalf of a connected account' })
  createPost(
    @Param('tenantId') tenantId: string,
    @Param('accountId') accountId: string,
    @Body() dto: CreateLinkedinPostDto,
  ) {
    return this.service.createPost(tenantId, accountId, dto);
  }
}
