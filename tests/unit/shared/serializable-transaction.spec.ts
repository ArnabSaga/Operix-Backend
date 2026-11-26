import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../src/database/prisma.service';
import {
  MAX_TRANSACTION_RETRIES,
  runSerializableTransaction,
} from '../../../src/shared/database/serializable-transaction';
import type { PrismaTransactionClient } from '../../../src/shared/database/transaction-client.type';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant';
import { AppException } from '../../../src/shared/errors/app.exception';

const jestApi = import.meta.jest;

function createKnownRequestError(
  code: string,
  meta?: Record<string, unknown>,
): Error {
  return new Prisma.PrismaClientKnownRequestError('Prisma error', {
    code,
    clientVersion: 'test',
    ...(meta !== undefined ? { meta } : {}),
  });
}

/** The raw-query failure shape where Prisma surfaces the SQLSTATE as meta.code. */
function createRawSqlStateError(sqlState: string): Error {
  return createKnownRequestError('P2010', { code: sqlState });
}

/** The raw-query failure shape produced by the pg driver adapter. */
function createDriverAdapterError(
  originalCode: string | undefined,
  kind: string,
): Error {
  return createKnownRequestError('P2010', {
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        ...(originalCode !== undefined ? { originalCode } : {}),
        originalMessage: 'raw failure',
        kind,
      },
    },
  });
}

/**
 * Rejects `times` calls with `error`, then resolves. Retry-success tests pass the
 * default of one rejection; exhaustion tests pass `MAX_TRANSACTION_RETRIES`.
 */
function prismaFailingWith(error: unknown, times = 1) {
  const transaction = jestApi.fn();
  for (
    let attempt = 0;
    attempt < Math.min(times, MAX_TRANSACTION_RETRIES);
    attempt += 1
  ) {
    transaction.mockRejectedValueOnce(error);
  }
  transaction.mockResolvedValue('ok');
  return {
    transaction,
    prisma: { $transaction: transaction } as unknown as PrismaService,
  };
}

describe('runSerializableTransaction', () => {
  it('retries P2034 transaction conflicts', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createKnownRequestError('P2034'),
    );

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).resolves.toBe('ok');

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('retries a raw PostgreSQL 40001 serialization failure', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createRawSqlStateError('40001'),
    );

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).resolves.toBe('ok');

    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('retries a raw PostgreSQL 40P01 deadlock', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createRawSqlStateError('40P01'),
    );

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).resolves.toBe('ok');

    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('retries a driver adapter originalCode 40001', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createDriverAdapterError('40001', 'SomeOtherKind'),
    );

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).resolves.toBe('ok');

    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('retries a TransactionWriteConflict driver classification', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createDriverAdapterError(undefined, 'TransactionWriteConflict'),
    );

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).resolves.toBe('ok');

    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('does not retry a raw error that is not a conflict', async () => {
    const failure = createRawSqlStateError('42P01');
    const { prisma, transaction } = prismaFailingWith(failure);

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).rejects.toBe(failure);

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('does not retry a non Prisma error', async () => {
    const failure = createKnownRequestError('P2002');
    const { prisma, transaction } = prismaFailingWith(failure);

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).rejects.toBe(failure);

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('propagates an AppException without retrying', async () => {
    const failure = new AppException(
      409,
      'TASK_NOT_ASSIGNABLE',
      'Business rejection.',
    );
    const { prisma, transaction } = prismaFailingWith(failure);

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).rejects.toBe(failure);

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('propagates a plain Error without retrying', async () => {
    const failure = new Error('unexpected');
    const { prisma, transaction } = prismaFailingWith(failure);

    await expect(
      runSerializableTransaction(prisma, () => Promise.resolve('result')),
    ).rejects.toBe(failure);

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('bounds raw conflict retries to MAX_TRANSACTION_RETRIES attempts', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createRawSqlStateError('40001'),
      MAX_TRANSACTION_RETRIES,
    );

    try {
      await runSerializableTransaction(prisma, () => Promise.resolve('result'));
      throw new Error('Expected transaction to fail.');
    } catch (error) {
      expect(
        (error as { getResponse: () => unknown }).getResponse(),
      ).toMatchObject({ code: APP_ERROR_CODE.CONCURRENT_MODIFICATION });
    }

    expect(transaction).toHaveBeenCalledTimes(MAX_TRANSACTION_RETRIES);
  });

  it('returns a controlled conflict after retry exhaustion', async () => {
    const { prisma, transaction } = prismaFailingWith(
      createKnownRequestError('P2034'),
      MAX_TRANSACTION_RETRIES,
    );

    try {
      await runSerializableTransaction(prisma, () => Promise.resolve('result'));
      throw new Error('Expected transaction to fail.');
    } catch (error) {
      const exception = error as {
        getStatus: () => number;
        getResponse: () => unknown;
      };

      expect(transaction).toHaveBeenCalledTimes(MAX_TRANSACTION_RETRIES);
      expect(exception.getStatus()).toBe(409);
      expect(exception.getResponse()).toMatchObject({
        code: APP_ERROR_CODE.CONCURRENT_MODIFICATION,
      });
    }
  });

  it('forwards explicit timeout and maxWait without changing the default', async () => {
    const prisma = {
      $transaction: jestApi.fn().mockResolvedValue('ok'),
    };

    await expect(
      runSerializableTransaction(
        prisma as unknown as PrismaService,
        () => Promise.resolve('result'),
        { timeoutMs: 15000, maxWaitMs: 3000 },
      ),
    ).resolves.toBe('ok');

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 15000,
      maxWait: 3000,
    });
  });

  it('passes the transaction client through to the callback', async () => {
    const tx = { task: { findFirst: jestApi.fn() } };
    const callback = jestApi.fn((client: PrismaTransactionClient) =>
      Promise.resolve(client),
    );
    const prisma = {
      $transaction: jestApi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
    } as unknown as PrismaService;

    await expect(runSerializableTransaction(prisma, callback)).resolves.toBe(
      tx,
    );
    expect(callback).toHaveBeenCalledWith(tx);
  });
});
