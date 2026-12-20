import { createHash } from 'node:crypto';

import { getTestDatabaseUrl } from './test-database-url';

/**
 * UI-D05-C3-B2 disposable-database preflight.
 *
 * Integration suites in this repository create, mutate and delete real rows.
 * Before any of that is allowed to happen, the target database must be
 * *proven* to be a disposable one:
 *
 * 1. `TEST_DATABASE_URL` must be present (`getTestDatabaseUrl` fails closed).
 * 2. `DATABASE_URL` must not resolve to the same server + database, when it is
 *    present in the environment.
 * 3. The operator must explicitly acknowledge the target database name through
 *    `OPERIX_DISPOSABLE_DATABASE_ACK`. A name containing "test" is *not*
 *    treated as evidence of anything - the acknowledgement forces a human to
 *    name the database they intend to destroy.
 *
 * Credentials are never logged. Only the scheme, host, port, database name and
 * a short fingerprint of the normalized identity are returned.
 */

export interface DisposableDatabaseIdentity {
  scheme: string;
  host: string;
  port: string;
  database: string;
  /** First 12 hex chars of SHA-256 over `scheme://host:port/path`. */
  fingerprint: string;
}

export const DISPOSABLE_DATABASE_ACK_KEY = 'OPERIX_DISPOSABLE_DATABASE_ACK';

function normalizeIdentity(connectionString: string): string {
  const url = new URL(connectionString);

  return `${url.protocol}//${url.host}${url.pathname}`;
}

export function describeDatabaseIdentity(
  connectionString: string,
): DisposableDatabaseIdentity {
  const url = new URL(connectionString);
  const fingerprint = createHash('sha256')
    .update(normalizeIdentity(connectionString))
    .digest('hex')
    .slice(0, 12);

  return {
    scheme: url.protocol.replace(/:$/, ''),
    host: url.hostname,
    port: url.port === '' ? 'default' : url.port,
    database: url.pathname.replace(/^\//, ''),
    fingerprint,
  };
}

/**
 * Fails closed unless the target is an explicitly-acknowledged disposable
 * database that differs from the development database.
 */
export function assertDisposableTestDatabase(
  environment: NodeJS.ProcessEnv = process.env,
): DisposableDatabaseIdentity {
  const testUrl = getTestDatabaseUrl(environment);
  const test = describeDatabaseIdentity(testUrl);

  const developmentUrl = environment.DATABASE_URL;

  if (developmentUrl) {
    const development = describeDatabaseIdentity(developmentUrl);

    if (development.fingerprint === test.fingerprint) {
      throw new Error(
        `Refusing to run destructive integration tests: TEST_DATABASE_URL resolves to the same database as DATABASE_URL (${test.host}/${test.database}).`,
      );
    }
  }

  const acknowledgement = environment[DISPOSABLE_DATABASE_ACK_KEY];

  if (!acknowledgement) {
    throw new Error(
      `Refusing to run destructive integration tests: set ${DISPOSABLE_DATABASE_ACK_KEY} to the exact disposable database name ("${test.database}") after verifying it contains no irreplaceable records.`,
    );
  }

  if (acknowledgement !== test.database) {
    throw new Error(
      `Refusing to run destructive integration tests: ${DISPOSABLE_DATABASE_ACK_KEY} does not match the database resolved from TEST_DATABASE_URL (expected "${test.database}").`,
    );
  }

  return test;
}
