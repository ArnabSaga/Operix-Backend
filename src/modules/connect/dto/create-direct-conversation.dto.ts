import { IsUUID } from 'class-validator';

export class CreateDirectConversationDto {
  /** Public UUID of the intended recipient, never a database id. */
  @IsUUID('4')
  userId!: string;
}
