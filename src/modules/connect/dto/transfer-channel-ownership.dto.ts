import { IsUUID } from 'class-validator';

export class TransferChannelOwnershipDto {
  /** Public UUID of an existing participant who will become the new owner. */
  @IsUUID('4')
  userId!: string;
}
