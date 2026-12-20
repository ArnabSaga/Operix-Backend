import { IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { TaskBatchScope } from '../../../../generated/prisma/enums.js';

/**
 * Query contract for the read-only Everyone eligibility preview.
 *
 * `teamId` is a public Team UUID; the global public-identifier pipe validates
 * its format, and the service enforces the scope/Team pairing rule.
 */
export class BulkRecipientPreviewQueryDto {
  @IsEnum(TaskBatchScope)
  scope!: TaskBatchScope;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;
}
