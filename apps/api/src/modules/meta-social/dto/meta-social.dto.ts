import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsOptional, IsArray, IsIn, IsDateString } from 'class-validator';

export class ConnectMetaSocialDto {
  @ApiProperty({ enum: ['instagram', 'facebook'] })
  @IsIn(['instagram', 'facebook'])
  channel!: 'instagram' | 'facebook';

  @ApiProperty({ description: 'Instagram account ID or Facebook Page ID' })
  @IsString()
  accountId!: string;

  @ApiProperty({ description: 'Display name from Meta Graph API' })
  @IsString()
  accountName!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  username?: string;

  /** Long-lived Page Access Token — MUST NOT be logged or returned to frontend after save. */
  @ApiProperty({ description: 'Long-lived page access token from Meta OAuth' })
  @IsString()
  accessToken!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: string[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  agentId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class SetMetaSocialAgentDto {
  @ApiProperty({ nullable: true })
  @IsOptional()
  @IsString()
  agentId?: string | null;
}
