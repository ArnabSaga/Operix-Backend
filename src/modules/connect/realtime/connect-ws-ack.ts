import { HttpException } from '@nestjs/common';
import { APP_ERROR_CODE } from '../../../shared/errors/app-error-code.constant.js';
import type {
  ConnectAck,
  ConnectAckError,
} from './connect-realtime.interface.js';

/**
 * Normalizes an expected policy failure into an acknowledgement.
 *
 * Handlers return failures as `{ ok: false }` instead of throwing so a client
 * always gets a deterministic, privacy-safe reply on the acknowledgement
 * callback, and an unexpected internal error never leaks a stack trace or a
 * database message over the wire.
 */
export function toErrorAck<T>(error: unknown): ConnectAck<T> {
  return { ok: false, error: describeError(error) };
}

function describeError(error: unknown): ConnectAckError {
  if (error instanceof HttpException) {
    const response = error.getResponse();

    if (typeof response === 'object' && response !== null) {
      const record = response as Record<string, unknown>;
      const code =
        typeof record.code === 'string'
          ? record.code
          : APP_ERROR_CODE.INTERNAL_SERVER_ERROR;
      const message =
        typeof record.message === 'string'
          ? record.message
          : 'The request could not be completed.';

      return { code, message };
    }

    return {
      code: APP_ERROR_CODE.INTERNAL_SERVER_ERROR,
      message: 'The request could not be completed.',
    };
  }

  return {
    code: APP_ERROR_CODE.INTERNAL_SERVER_ERROR,
    message: 'The request could not be completed.',
  };
}

/** True for errors that are safe to report to the caller as-is. */
export function isExpectedError(error: unknown): boolean {
  return error instanceof HttpException;
}
