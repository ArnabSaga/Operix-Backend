import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OperixAuthModule } from '../auth/auth.module.js';
import { NotificationController } from './notification.controller.js';
import { NotificationService } from './notification.service.js';
import { PerformanceRecognitionService } from './performance-recognition.service.js';
import { TeamRiskService } from './team-risk.service.js';

@Module({
  imports: [PrismaModule, OperixAuthModule],
  controllers: [NotificationController],
  providers: [
    NotificationService,
    TeamRiskService,
    PerformanceRecognitionService,
  ],
  exports: [
    NotificationService,
    TeamRiskService,
    PerformanceRecognitionService,
  ],
})
export class NotificationModule {}
