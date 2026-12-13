import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { RbacModule } from '../../shared/rbac/rbac.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { MetaSocialModule } from '../meta-social/meta-social.module';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';

@Module({
  imports: [HttpModule, RbacModule, WhatsappModule, MetaSocialModule],
  controllers: [ConversationsController],
  providers: [ConversationsService],
  exports: [ConversationsService],
})
export class ConversationModule {}
