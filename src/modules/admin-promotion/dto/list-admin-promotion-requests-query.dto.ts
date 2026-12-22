import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { AdminPromotionRequestStatus } from '../../../../generated/prisma/enums.js';

export class ListAdminPromotionRequestsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  limit?: number;

  @IsOptional()
  @IsEnum(AdminPromotionRequestStatus)
  status?: AdminPromotionRequestStatus;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  q?: string;
}
