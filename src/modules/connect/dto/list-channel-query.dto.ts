import { IsEnum, IsOptional } from 'class-validator';
import { ChatChannelVisibility } from '../../../../generated/prisma/enums.js';
import { PaginationQueryDto } from '../../../shared/pagination/pagination.dto.js';

export class ListChannelQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(ChatChannelVisibility)
  visibility?: ChatChannelVisibility;
}
