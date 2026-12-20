export interface ApplicationConfiguration {
  app: {
    nodeEnvironment: string;
    port: number;
    frontendOrigins: string[];
    frontendAppUrl: string;
    swaggerEnabled: boolean;
    throttleTtlMs: number;
    throttleLimit: number;
    businessTimezone: string;
  };

  database: {
    url: string;
  };

  auth: {
    secret: string;
    baseUrl: string;
  };

  smtp: {
    enabled: boolean;
    host: string;
    port: number | null;
    secure: boolean;
    user: string;
    pass: string;
    fromEmail: string;
    fromName: string;
  };

  fileStorage: {
    enabled: boolean;
    cloudinaryCloudName: string;
    cloudinaryApiKey: string;
    cloudinaryApiSecret: string;
    cloudinaryFolder: string;
  };

  registration: {
    rateLimitSecret: string;
    cronSecret: string;
  };

  ai: {
    enabled: boolean;
    provider: string;
    apiKey: string;
    model: string;
    timeoutMs: number;
  };

  rateLimit: {
    apiSecret: string;
  };

  connect: {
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
  };
}

export default function configuration(): ApplicationConfiguration {
  return {
    app: {
      nodeEnvironment: process.env.NODE_ENV ?? 'development',

      port: Number(process.env.PORT ?? 5000),

      frontendOrigins: (process.env.FRONTEND_URL ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),

      frontendAppUrl: process.env.FRONTEND_APP_URL ?? '',

      swaggerEnabled: resolveSwaggerEnabled(
        process.env.NODE_ENV ?? 'development',
        process.env.SWAGGER_ENABLED,
      ),

      throttleTtlMs: Number(process.env.THROTTLE_TTL_MS ?? 60_000),

      throttleLimit: Number(process.env.THROTTLE_LIMIT ?? 100),
      businessTimezone: process.env.OPERIX_BUSINESS_TIMEZONE ?? '',
    },

    database: {
      url: process.env.DATABASE_URL ?? '',
    },

    auth: {
      secret: process.env.BETTER_AUTH_SECRET ?? '',
      baseUrl: process.env.BETTER_AUTH_URL ?? '',
    },

    smtp: {
      enabled: process.env.SMTP_ENABLED === 'true',
      host: process.env.SMTP_HOST ?? '',
      port:
        process.env.SMTP_PORT === undefined ||
        process.env.SMTP_PORT.trim().length === 0
          ? null
          : Number(process.env.SMTP_PORT),
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER ?? '',
      pass: process.env.SMTP_PASS ?? '',
      fromEmail: process.env.SMTP_FROM_EMAIL ?? '',
      fromName: process.env.SMTP_FROM_NAME ?? 'Operix',
    },

    fileStorage: {
      enabled: process.env.FILE_STORAGE_ENABLED === 'true',
      cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME ?? '',
      cloudinaryApiKey: process.env.CLOUDINARY_API_KEY ?? '',
      cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET ?? '',
      cloudinaryFolder: process.env.CLOUDINARY_FOLDER ?? 'operix',
    },

    registration: {
      rateLimitSecret: process.env.REGISTRATION_RATE_LIMIT_SECRET ?? '',
      cronSecret: process.env.CRON_SECRET ?? '',
    },

    ai: {
      enabled: process.env.AI_ENABLED === 'true',
      provider: process.env.AI_PROVIDER ?? '',
      apiKey: process.env.GEMINI_API_KEY ?? '',
      model: process.env.GEMINI_MODEL ?? '',
      timeoutMs: Number(process.env.AI_TIMEOUT_MS ?? 30_000),
    },

    rateLimit: {
      apiSecret: process.env.API_RATE_LIMIT_SECRET ?? '',
    },

    // CONNECT-B3 real-time transport. Every value is optional and has a safe
    // default so an existing deployment keeps starting without new variables.
    connect: {
      presenceAwayAfterMs: positiveInteger(
        process.env.CONNECT_PRESENCE_AWAY_AFTER_MS,
        300_000,
      ),
      presenceOfflineGraceMs: positiveInteger(
        process.env.CONNECT_PRESENCE_OFFLINE_GRACE_MS,
        30_000,
      ),
      typingTtlMs: positiveInteger(process.env.CONNECT_TYPING_TTL_MS, 6_000),
      maintenanceIntervalMs: positiveInteger(
        process.env.CONNECT_MAINTENANCE_INTERVAL_MS,
        15_000,
      ),
      sessionRevalidationIntervalMs: positiveInteger(
        process.env.CONNECT_SESSION_REVALIDATION_INTERVAL_MS,
        60_000,
      ),
      maxConnectionsPerUser: positiveInteger(
        process.env.CONNECT_MAX_CONNECTIONS_PER_USER,
        10,
      ),
      maxSubscriptionsPerSocket: positiveInteger(
        process.env.CONNECT_MAX_SUBSCRIPTIONS_PER_SOCKET,
        200,
      ),
      maxHttpBufferSizeBytes: positiveInteger(
        process.env.CONNECT_MAX_HTTP_BUFFER_SIZE,
        65_536,
      ),
      messageRateLimit: positiveInteger(
        process.env.CONNECT_MESSAGE_RATE_LIMIT,
        60,
      ),
      typingRateLimit: positiveInteger(
        process.env.CONNECT_TYPING_RATE_LIMIT,
        120,
      ),
      subscribeRateLimit: positiveInteger(
        process.env.CONNECT_SUBSCRIBE_RATE_LIMIT,
        120,
      ),
    },
  };
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim().length === 0) {
    return fallback;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveSwaggerEnabled(
  nodeEnvironment: string,
  value: string | undefined,
): boolean {
  if (value === undefined) {
    return nodeEnvironment !== 'production';
  }

  return value === 'true';
}
