import type { ConfigService } from '@nestjs/config';

/**
 * Typed CONNECT-B3 tunables.
 *
 * Every threshold lives here so no gateway path hard-codes a timing value. The
 * Nest provider reads them from `configuration.connect`; unit tests build the
 * same object directly with `createConnectRealtimeOptions`.
 */
export interface ConnectRealtimeOptions {
  presenceAwayAfterMs: number;
  presenceOfflineGraceMs: number;
  typingTtlMs: number;
  maintenanceIntervalMs: number;
  sessionRevalidationIntervalMs: number;
  maxConnectionsPerUser: number;
  maxSubscriptionsPerSocket: number;
  maxHttpBufferSizeBytes: number;
  messageRateLimit: number;
  typingRateLimit: number;
  subscribeRateLimit: number;
  /** CORS/Origin allowlist shared with the HTTP layer. */
  frontendOrigins: string[];
}

export const CONNECT_REALTIME_OPTIONS = Symbol('CONNECT_REALTIME_OPTIONS');

export function createConnectRealtimeOptions(
  overrides: Partial<ConnectRealtimeOptions> = {},
): ConnectRealtimeOptions {
  return {
    presenceAwayAfterMs: 300_000,
    presenceOfflineGraceMs: 30_000,
    typingTtlMs: 6_000,
    maintenanceIntervalMs: 15_000,
    sessionRevalidationIntervalMs: 60_000,
    maxConnectionsPerUser: 10,
    maxSubscriptionsPerSocket: 200,
    maxHttpBufferSizeBytes: 65_536,
    messageRateLimit: 60,
    typingRateLimit: 120,
    subscribeRateLimit: 120,
    frontendOrigins: ['http://localhost:3000'],
    ...overrides,
  };
}

export function connectRealtimeOptionsFromConfig(
  config: ConfigService,
): ConnectRealtimeOptions {
  return {
    presenceAwayAfterMs: config.getOrThrow<number>(
      'connect.presenceAwayAfterMs',
    ),
    presenceOfflineGraceMs: config.getOrThrow<number>(
      'connect.presenceOfflineGraceMs',
    ),
    typingTtlMs: config.getOrThrow<number>('connect.typingTtlMs'),
    maintenanceIntervalMs: config.getOrThrow<number>(
      'connect.maintenanceIntervalMs',
    ),
    sessionRevalidationIntervalMs: config.getOrThrow<number>(
      'connect.sessionRevalidationIntervalMs',
    ),
    maxConnectionsPerUser: config.getOrThrow<number>(
      'connect.maxConnectionsPerUser',
    ),
    maxSubscriptionsPerSocket: config.getOrThrow<number>(
      'connect.maxSubscriptionsPerSocket',
    ),
    maxHttpBufferSizeBytes: config.getOrThrow<number>(
      'connect.maxHttpBufferSizeBytes',
    ),
    messageRateLimit: config.getOrThrow<number>('connect.messageRateLimit'),
    typingRateLimit: config.getOrThrow<number>('connect.typingRateLimit'),
    subscribeRateLimit: config.getOrThrow<number>('connect.subscribeRateLimit'),
    frontendOrigins: config.getOrThrow<string[]>('app.frontendOrigins'),
  };
}
