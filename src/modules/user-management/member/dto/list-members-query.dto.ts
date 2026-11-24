import { IsOptional, IsUUID } from 'class-validator';
import { PaginationQueryDto } from '../../../../shared/pagination/pagination.dto.js';

/**
 * Query contract for the Member list.
 *
 * `teamId` is an optional public Team UUID. The filter is applied *in addition*
 * to the viewer's Member scope, so a Team the viewer does not administer
 * resolves to an empty page rather than a distinguishable error.
 */
export class ListMembersQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID('4')
  teamId?: string;
}
