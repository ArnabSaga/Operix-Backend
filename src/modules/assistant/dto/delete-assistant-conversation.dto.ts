import { Transform } from 'class-transformer';
import { Equals, IsBoolean } from 'class-validator';

const parseBoolean = ({ value }: { value: unknown }): unknown => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
};

export class DeleteAssistantConversationQueryDto {
  @Transform(parseBoolean)
  @IsBoolean()
  @Equals(true, { message: 'confirm must be true to delete a conversation.' })
  confirm!: boolean;
}
