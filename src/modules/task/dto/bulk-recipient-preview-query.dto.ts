import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  TaskBatchRecipientMode,
  TaskBatchScope,
} from '../../../../generated/prisma/enums.js';

/**
 * Query contract for the read-only bulk recipient eligibility preview.
 *
 * `teamId` is a public Team UUID; the selected recipient list is passed as a
 * comma-separated list of public User UUIDs. The service validates every value.
 */
export class BulkRecipientPreviewQueryDto {
  @IsEnum(TaskBatchScope)
  scope!: TaskBatchScope;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;

  @IsOptional()
  @IsEnum(TaskBatchRecipientMode)
  recipientMode?: TaskBatchRecipientMode;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
    return value;
  })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  recipientIds?: string[];
}

export class BulkRecipientOptionsQueryDto {
  @IsEnum(TaskBatchScope)
  scope!: TaskBatchScope;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}
