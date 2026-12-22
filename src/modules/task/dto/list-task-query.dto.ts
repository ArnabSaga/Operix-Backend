import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
} from '../../../../generated/prisma/enums.js';
import { PaginationQueryDto } from '../../../shared/pagination/pagination.dto.js';
import { TaskSort } from '../task.constant.js';

export class ListTaskQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(TaskScope)
  scope?: TaskScope;

  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  responsibleUserId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  ownerId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  recurrenceId?: string;

  @IsOptional()
  @IsEnum(TaskRecurrenceFrequency)
  recurrenceFrequency?: TaskRecurrenceFrequency;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') {
      return true;
    }

    if (value === 'false') {
      return false;
    }

    return value;
  })
  @IsBoolean()
  overdue?: boolean;

  /**
   * Read-only discovery filter for the Task Board `Available` view. It narrows
   * to Tasks that `claimTask` would currently accept and, together with the
   * controller's `ORGANIZATION` read mode, selects the Open Claim discovery
   * pool: organization-wide GLOBAL Tasks, plus the current Team's TEAM Tasks for
   * a Member. It never grants claim authority, which stays role-gated in the
   * mutation path.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') {
      return true;
    }

    if (value === 'false') {
      return false;
    }

    return value;
  })
  @IsBoolean()
  claimable?: boolean;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  q?: string;

  /**
   * Read-only deadline filter for the right-side "Upcoming Deadlines" panel.
   * It selects active Tasks with a due date at or after the server's current
   * time, so that panel is not derived from the currently visible table page.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') {
      return true;
    }

    if (value === 'false') {
      return false;
    }

    return value;
  })
  @IsBoolean()
  upcoming?: boolean;

  @IsOptional()
  @IsEnum(TaskSort)
  sort?: TaskSort;
}
