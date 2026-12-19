import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RbacGuard } from '../../shared/rbac/rbac.guard';
import { Roles } from '../../shared/rbac/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/auth.service';
import { PlanExempt, RequiresFeature } from '../../shared/plans/requires-feature.decorator';
import { VoiceService } from './voice.service';

export class ConnectVoiceProviderDto {
  @ApiProperty({ description: 'Chave privada (Private Key) da conta Vapi do cliente' })
  @IsString()
  @MinLength(16)
  @MaxLength(200)
  apiKey!: string;
}

@ApiTags('voice')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RbacGuard)
@Controller('tenants/:tenantId/voice/connection')
@RequiresFeature('voice')
export class VoiceController {
  constructor(private readonly service: VoiceService) {}

  @Get()
  @Roles('viewer')
  @PlanExempt()
  @ApiOperation({ summary: 'Situação da conta de telefonia (chave sempre mascarada)' })
  get(@Param('tenantId') tenantId: string) {
    return this.service.getConnection(tenantId);
  }

  @Put()
  @Roles('admin')
  @ApiOperation({ summary: 'Conectar ou trocar a chave Vapi, validada no fornecedor antes de salvar' })
  connect(@Param('tenantId') tenantId: string, @Body() dto: ConnectVoiceProviderDto, @CurrentUser() user: JwtPayload) {
    return this.service.connect(tenantId, dto.apiKey, user.sub);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  @Roles('manager')
  @ApiOperation({ summary: 'Revalidar a chave salva no fornecedor' })
  test(@Param('tenantId') tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.service.test(tenantId, user.sub);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('admin')
  @PlanExempt()
  @ApiOperation({ summary: 'Desconectar a conta de telefonia' })
  async disconnect(@Param('tenantId') tenantId: string, @CurrentUser() user: JwtPayload) {
    await this.service.disconnect(tenantId, user.sub);
  }
}
