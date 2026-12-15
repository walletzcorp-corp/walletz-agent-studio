import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsOptional, IsArray, IsIn, IsDateString } from 'class-validator';

export class ConnectLinkedinDto {
  @ApiProperty({ enum: ['member', 'organization'] })
  @IsIn(['member', 'organization'])
  accountType!: 'member' | 'organization';

  @ApiProperty({ description: 'LinkedIn member ID or organization ID' })
  @IsString()
  accountId!: string;

  @ApiProperty({ description: 'Display name' })
  @IsString()
  accountName!: string;

  @ApiProperty({ required: false, description: 'LinkedIn vanity URL slug' })
  @IsOptional()
  @IsString()
  vanityName?: string;

  /** OAuth access token — MUST NOT be logged or returned to frontend after save. */
  @ApiProperty({ description: 'LinkedIn OAuth access token' })
  @IsString()
  accessToken!: string;

  @ApiProperty({ required: false, description: 'LinkedIn OAuth refresh token' })
  @IsOptional()
  @IsString()
  refreshToken?: string;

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

  @ApiProperty({ required: false })
  @IsOptional()
  @IsDateString()
  refreshExpiresAt?: string;
}

export class SetLinkedinAgentDto {
  @ApiProperty({ nullable: true })
  @IsOptional()
  @IsString()
  agentId?: string | null;
}

export class CreateLinkedinPostDto {
  @ApiProperty({ description: 'Post text content' })
  @IsString()
  text!: string;

  @ApiProperty({ required: false, description: 'Visibility: PUBLIC or CONNECTIONS', enum: ['PUBLIC', 'CONNECTIONS'] })
  @IsOptional()
  @IsIn(['PUBLIC', 'CONNECTIONS'])
  visibility?: 'PUBLIC' | 'CONNECTIONS';
}
