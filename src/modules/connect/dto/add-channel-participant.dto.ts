import { IsUUID } from 'class-validator';

export class AddChannelParticipantDto {
  @IsUUID('4')
  userId!: string;
}
