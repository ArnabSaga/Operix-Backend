import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsOptional,
  IsInt,
  Max,
  Min,
  ValidateNested,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskScope,
} from '../../../../generated/prisma/enums.js';

/**
 * Explicit creation intent.
 *
 * TypeScript-only: the persisted contract stays `status` + `allowSelfClaim`, so
 * no Prisma enum and no migration are involved.
 */
export const TASK_ASSIGNMENT_STRATEGY = {
  DIRECT_ASSIGN: 'DIRECT_ASSIGN',
  OPEN_CLAIM: 'OPEN_CLAIM',
} as const;

export type TaskAssignmentStrategy =
  (typeof TASK_ASSIGNMENT_STRATEGY)[keyof typeof TASK_ASSIGNMENT_STRATEGY];

export class CreateTaskRecurrenceDto {
  @IsEnum(TaskRecurrenceFrequency)
  frequency!: TaskRecurrenceFrequency;

  /**
   * Reminder lead time. Omitted keeps the legacy 1440-minute default; explicit
   * null disables deadline reminders for this series.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_080)
  reminderLeadMinutes?: number | null;
}

export class CreateTaskDistributionDto {
  @IsBoolean()
  @Equals(true)
  notifyAll!: true;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  scheduledAt?: Date;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_080)
  leadMinutes?: number;
}

export class CreateTaskDto {
  @IsString()
  @MinLength(1)
  @MaxLength(180)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5_000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  remarks?: string;

  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  dueAt?: Date;

  @IsOptional()
  @IsEnum(TaskScope)
  scope?: TaskScope;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  categoryId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  responsibleUserId?: string;

  @IsOptional()
  @IsEnum(TaskCompletionMode)
  completionMode?: TaskCompletionMode;

  @IsOptional()
  @IsBoolean()
  allowSelfClaim?: boolean;

  @IsOptional()
  @IsIn([
    TASK_ASSIGNMENT_STRATEGY.DIRECT_ASSIGN,
    TASK_ASSIGNMENT_STRATEGY.OPEN_CLAIM,
  ])
  assignmentStrategy?: TaskAssignmentStrategy;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateTaskRecurrenceDto)
  recurrence?: CreateTaskRecurrenceDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateTaskDistributionDto)
  distribution?: CreateTaskDistributionDto;
}
