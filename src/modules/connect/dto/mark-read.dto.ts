import { IsString, Matches } from 'class-validator';

export class MarkReadDto {
  /**
   * The highest committed sequence the reader has seen. It must reference an
   * existing message in this conversation; a future or invented cursor is
   * rejected instead of clamped.
   */
  @IsString()
  @Matches(/^(0|[1-9]\d{0,18})$/, {
    message: 'sequence must be a non-negative decimal sequence.',
  })
  sequence!: string;
}
