import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import { ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH } from '../assistant-conversation.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class RenameAssistantConversationDto {
  @Transform(trimString)
  @IsString()
  @Length(1, ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH)
  title!: string;
}
