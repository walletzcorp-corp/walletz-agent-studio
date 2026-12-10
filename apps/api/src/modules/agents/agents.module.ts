import { Module } from '@nestjs/common';
import { AgentsController } from './agents.controller';
import { AgentsService } from './agents.service';
import { VerticalTemplatesService } from './vertical-templates.service';
import { RbacModule } from '../../shared/rbac/rbac.module';

@Module({
  imports: [RbacModule],
  controllers: [AgentsController],
  providers: [AgentsService, VerticalTemplatesService],
  exports: [AgentsService, VerticalTemplatesService],
})
export class AgentsModule {}
