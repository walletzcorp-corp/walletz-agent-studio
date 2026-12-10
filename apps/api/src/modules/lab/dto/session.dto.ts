import { IsString, IsOptional, IsArray, ValidateNested, IsIn, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class SessionMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] })
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty()
  @IsString()
  @MaxLength(50000)
  content!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  traceId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  error?: string;
}

export class CreateLabSessionDto {
  @ApiProperty()
  @IsString()
  agentId!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiProperty({ required: false, enum: ['simulation', 'integration'], default: 'simulation' })
  @IsOptional()
  @IsIn(['simulation', 'integration'])
  mode?: 'simulation' | 'integration';
}

export class UpdateLabSessionDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiProperty({ required: false, type: [SessionMessageDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SessionMessageDto)
  messages?: SessionMessageDto[];
}
