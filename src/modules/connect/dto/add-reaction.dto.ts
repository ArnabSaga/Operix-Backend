import { HttpStatus } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import {
  CONNECT_ERROR_CODE,
  CONNECT_REACTION_MAX_LENGTH,
} from '../connect.constant.js';
import { AppException } from '../../../shared/errors/app.exception.js';

/**
 * A reaction is a single short token without whitespace or control
 * characters. Multi-code-point emoji (family, flag, skin tone) remain valid;
 * the only rejected forms are blank, over-long, or whitespace-bearing values.
 */
export const REACTION_EMOJI_PATTERN = /^\S+$/u;

export function isReactionEmoji(value: string): boolean {
  if (value.length === 0 || value.length > CONNECT_REACTION_MAX_LENGTH) {
    return false;
  }

  if (!REACTION_EMOJI_PATTERN.test(value)) {
    return false;
  }

  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f) {
      return false;
    }
  }

  return true;
}

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class AddReactionDto {
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_REACTION_MAX_LENGTH)
  @Matches(REACTION_EMOJI_PATTERN, {
    message: 'emoji must not contain whitespace or control characters.',
  })
  emoji!: string;
}

export function assertReactionEmoji(value: string): void {
  if (!isReactionEmoji(value)) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.REACTION_INVALID,
      'emoji must be 1–64 characters without whitespace or control characters.',
    );
  }
}
