import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const trimString = (value: unknown): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * UI-USER-PROFILE-B1.
 *
 * The complete self-service write allowlist. Only `name` and `designation` are
 * declared; the global ValidationPipe runs with `whitelist` and
 * `forbidNonWhitelisted`, so a body carrying `email`, `employeeId`, `role`,
 * `status`, `teamId`, `password` or any other property is rejected with a 400
 * before the service is reached.
 *
 * `role`, `status`, `employeeId`, Team membership and credentials stay owned by
 * their dedicated account-management and authentication workflows.
 */
export class UpdateProfileDto {
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(120)
  designation?: string | null;
}
