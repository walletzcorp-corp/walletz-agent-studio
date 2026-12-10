import {
  Controller, Post, Get, Patch, Delete, Body, Param, Query,
  UseGuards, HttpCode, HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RbacGuard } from '../../shared/rbac/rbac.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { LabService } from './lab.service';
import { LabChatDto } from './dto/chat.dto';
import { CreateLabSessionDto, UpdateLabSessionDto } from './dto/session.dto';
import { Roles } from '../../shared/rbac/roles.decorator';

@ApiTags('lab')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RbacGuard)
@Controller('tenants/:tenantId/lab')
export class LabController {
  constructor(private readonly labService: LabService) {}

  @Post('chat')
  @Roles('manager')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Test agent in the lab with RAG' })
  chat(
    @Param('tenantId') tenantId: string,
    @Body() dto: LabChatDto,
  ) {
    // Teste nunca age em nome de um contato: IDs vindos da requisição não são usados.
    return this.labService.chat(dto, tenantId);
  }

  // ── Lab session persistence ────────────────────────────────────────────────

  @Post('sessions')
  @Roles('manager')
  @ApiOperation({ summary: 'Create a new lab session (persisted chat)' })
  createSession(
    @Param('tenantId') tenantId: string,
    @CurrentUser() user: { userId: string },
    @Body() dto: CreateLabSessionDto,
  ) {
    return this.labService.createSession(tenantId, user.userId, dto);
  }

  @Get('sessions')
  @Roles('manager')
  @ApiOperation({ summary: 'List lab sessions for this tenant' })
  @ApiQuery({ name: 'agentId', required: false })
  listSessions(
    @Param('tenantId') tenantId: string,
    @Query('agentId') agentId?: string,
  ) {
    return this.labService.listSessions(tenantId, agentId);
  }

  @Get('sessions/:sessionId')
  @Roles('manager')
  @ApiOperation({ summary: 'Get a lab session with full message history' })
  getSession(
    @Param('tenantId') tenantId: string,
    @Param('sessionId') sessionId: string,
  ) {
    return this.labService.getSession(tenantId, sessionId);
  }

  @Patch('sessions/:sessionId')
  @Roles('manager')
  @ApiOperation({ summary: 'Update a lab session (title or messages)' })
  updateSession(
    @Param('tenantId') tenantId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: UpdateLabSessionDto,
  ) {
    return this.labService.updateSession(tenantId, sessionId, dto);
  }

  @Delete('sessions/:sessionId')
  @Roles('manager')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a lab session' })
  deleteSession(
    @Param('tenantId') tenantId: string,
    @Param('sessionId') sessionId: string,
  ) {
    return this.labService.deleteSession(tenantId, sessionId);
  }
}
