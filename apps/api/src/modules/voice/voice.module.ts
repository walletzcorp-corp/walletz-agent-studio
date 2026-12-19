import { Module } from '@nestjs/common';
import { RbacModule } from '../../shared/rbac/rbac.module';
import { VapiClient } from './vapi.client';
import { VoiceController } from './voice.controller';
import { VoiceService } from './voice.service';

@Module({
  imports: [RbacModule],
  controllers: [VoiceController],
  providers: [VoiceService, VapiClient],
})
export class VoiceModule {}
