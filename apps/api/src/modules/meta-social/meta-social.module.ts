import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { RbacModule } from '../../shared/rbac/rbac.module';
import { CryptoModule } from '../../shared/crypto/crypto.module';
import { LabModule } from '../lab/lab.module';
import { AuditModule } from '../../shared/audit/audit.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { MetaSocialController } from './meta-social.controller';
import { MetaSocialService } from './meta-social.service';

@Module({
  imports: [
    HttpModule.register({ timeout: 15000 }),
    RbacModule,
    CryptoModule,
    LabModule,
    AuditModule,
    WebhooksModule,
  ],
  controllers: [MetaSocialController],
  providers: [MetaSocialService],
  exports: [MetaSocialService],
})
export class MetaSocialModule {}
