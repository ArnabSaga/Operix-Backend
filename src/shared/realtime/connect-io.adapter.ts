import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';

export interface ConnectIoAdapterOptions {
  /** Exact Origin allowlist shared with the HTTP CORS policy. */
  frontendOrigins: string[];
  /** Hard cap on a single engine.io message. */
  maxHttpBufferSizeBytes: number;
}

/**
 * Socket.IO adapter with a pre-upgrade Origin allowlist.
 *
 * Socket.IO's `cors` option only governs the polling transport. The WebSocket
 * upgrade is not a CORS request, so an explicit Origin check in `allowRequest`
 * is the only reliable way to enforce the allowlist for both transports. A
 * request without an Origin header is rejected as well: only the Operix frontend
 * is expected to open this namespace.
 */
export class ConnectIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly adapterOptions: ConnectIoAdapterOptions,
  ) {
    super(app);
  }

  override createIOServer(
    port: number,
    options?: ServerOptions & { namespace?: string; server?: unknown },
  ): unknown {
    return super.createIOServer(port, {
      ...options,
      serveClient: false,
      cors: {
        origin: this.adapterOptions.frontendOrigins,
        credentials: true,
      },
      allowRequest: (
        request: { headers: Record<string, string | string[] | undefined> },
        callback: (error: string | null | undefined, success: boolean) => void,
      ) => {
        const origin = request.headers.origin;

        if (
          typeof origin !== 'string' ||
          !this.adapterOptions.frontendOrigins.includes(origin)
        ) {
          callback(null, false);
          return;
        }

        callback(null, true);
      },
      maxHttpBufferSize: this.adapterOptions.maxHttpBufferSizeBytes,
      pingInterval: 25_000,
      pingTimeout: 20_000,
      // Connection-state recovery is deliberately not enabled: recovery is
      // served by the persisted REST afterSequence cursor, which also works
      // across instances and after a longer outage.
    });
  }
}
