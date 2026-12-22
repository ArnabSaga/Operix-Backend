import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OperixAuthModule } from '../auth/auth.module.js';
import { AdminPromotionController } from './admin-promotion.controller.js';
import { AdminPromotionService } from './admin-promotion.service.js';

@Module({
  imports: [PrismaModule, OperixAuthModule],
  controllers: [AdminPromotionController],
  providers: [AdminPromotionService],
})
export class AdminPromotionModule {}
