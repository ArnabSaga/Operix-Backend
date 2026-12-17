import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length } from 'class-validator';
import { ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH } from '../assistant-conversation.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateAssistantConversationDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH)
  title?: string;
}
