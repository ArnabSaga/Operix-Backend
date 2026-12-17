import { Module } from '@nestjs/common';
import { AiModule } from '../../shared/ai/ai.module.js';
import { OperixAuthModule } from '../auth/auth.module.js';
import { DashboardModule } from '../dashboard/dashboard.module.js';
import { TaskModule } from '../task/task.module.js';
import { AssistantConversationController } from './assistant-conversation.controller.js';
import { AssistantConversationService } from './assistant-conversation.service.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';

@Module({
  imports: [OperixAuthModule, AiModule, TaskModule, DashboardModule],
  controllers: [AssistantController, AssistantConversationController],
  providers: [AssistantService, AssistantConversationService],
})
export class AssistantModule {}
