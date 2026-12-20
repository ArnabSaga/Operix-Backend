import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { APP_ERROR_CODE } from '../errors/app-error-code.constant.js';
import { AppException } from '../errors/app.exception.js';
import type { PrismaTransactionClient } from './transaction-client.type.js';

export const MAX_TRANSACTION_RETRIES = 3;

export interface SerializableTransactionOptions {
  timeoutMs?: number;
  maxWaitMs?: number;
}

export async function runSerializableTransaction<T>(
  prisma: PrismaService,
  callback: (tx: PrismaTransactionClient) => Promise<T>,
  options?: SerializableTransactionOptions,
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_TRANSACTION_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(callback, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        ...(options?.timeoutMs !== undefined
          ? { timeout: options.timeoutMs }
          : {}),
        ...(options?.maxWaitMs !== undefined
          ? { maxWait: options.maxWaitMs }
          : {}),
      });
    } catch (error) {
      if (error instanceof AppException) {
        throw error;
      }

      if (isTransactionConflict(error)) {
        if (attempt < MAX_TRANSACTION_RETRIES) {
          continue;
        }

        throw new AppException(
          HttpStatus.CONFLICT,
          APP_ERROR_CODE.CONCURRENT_MODIFICATION,
          'The resource changed while processing this request. Please retry.',
        );
      }

      throw error;
    }
  }

  throw new AppException(
    HttpStatus.CONFLICT,
    APP_ERROR_CODE.CONCURRENT_MODIFICATION,
    'The resource changed while processing this request. Please retry.',
  );
}

export function isTransactionConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;

  if (error.code === 'P2034') return true;

  // A raw `SELECT ... FOR UPDATE` that loses a serializable race surfaces as a
  // raw-query failure carrying the PostgreSQL SQLSTATE (or a driver-adapter
  // write conflict) instead of P2034. Treat it as the same retryable conflict so
  // the lock protocol re-reads and returns a business error rather than a 500.
  const meta = error.meta as
    | {
        code?: unknown;
        driverAdapterError?: {
          cause?: { originalCode?: unknown; kind?: unknown };
        };
      }
    | undefined;
  if (meta?.code === '40001' || meta?.code === '40P01') return true;

  const cause = meta?.driverAdapterError?.cause;
  return (
    cause?.originalCode === '40001' ||
    cause?.originalCode === '40P01' ||
    cause?.kind === 'TransactionWriteConflict'
  );
}
