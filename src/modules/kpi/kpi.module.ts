import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OperixAuthModule } from '../auth/auth.module.js';
import { KpiController } from './kpi.controller.js';
import { KpiService } from './kpi.service.js';

@Module({
  imports: [PrismaModule, OperixAuthModule],
  controllers: [KpiController],
  providers: [KpiService],
})
export class KpiModule {}
