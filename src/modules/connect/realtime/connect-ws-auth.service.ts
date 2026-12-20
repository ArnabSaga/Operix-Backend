import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { IncomingHttpHeaders } from 'node:http';
import { UserStatus } from '../../../../generated/prisma/enums.js';
import type { UserRole } from '../../../../generated/prisma/enums.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';
import type { OperixAuth } from '../../auth/auth.factory.js';
import { OperixAuthService } from '../../auth/auth.service.js';
import { CONNECT_ERROR_CODE } from '../connect.constant.js';

export interface ConnectIdentity {
  /** Internal id. Never serialized into an event or acknowledgement. */
  userId: string;
  publicId: string;
  role: UserRole;
  status: UserStatus;
}

export type HandshakeResult =
  | { ok: true; identity: ConnectIdentity }
  | { ok: false; reason: 'AUTH_REQUIRED' | 'ACCOUNT_NOT_ACTIVE' };

/**
 * Reuses the application's existing Better Auth session and viewer resolution.
 *
 * There is deliberately no second authentication model: the same session cookie
 * that authenticates `/api/v1` authenticates the handshake, and the same
 * `OperixAuthService.getViewer` decides role, scope and lifecycle status.
 */
@Injectable()
export class ConnectWsAuthService {
  constructor(
    private readonly auth: AuthService<OperixAuth>,
    private readonly viewers: OperixAuthService,
  ) {}

  /**
   * Validates the handshake session cookie.
   *
   * Missing, invalid, revoked and expired sessions all resolve to `null` from
   * Better Auth and are reported as one generic `AUTH_REQUIRED` reason.
   */
  async authenticate(headers: IncomingHttpHeaders): Promise<HandshakeResult> {
    const session = await this.auth.api.getSession({
      headers: fromNodeHeaders(headers),
    });

    const sessionUserId = readSessionUserId(session);

    if (!sessionUserId) {
      return { ok: false, reason: 'AUTH_REQUIRED' };
    }

    return this.resolveIdentity(sessionUserId);
  }

  /**
   * Re-resolves session and account state for a live connection.
   *
   * Returns `null` when the session no longer exists or the account is no
   * longer ACTIVE. This is the periodic backstop for revocation paths that do
   * not run in this process.
   */
  async revalidate(
    headers: IncomingHttpHeaders,
  ): Promise<ConnectIdentity | null> {
    const result = await this.authenticate(headers);

    return result.ok ? result.identity : null;
  }

  /**
   * Fresh viewer for a single authorized event. Role and scope are re-read from
   * the database so a role change cannot be served from a stale handshake.
   */
  async resolveActiveViewer(userId: string): Promise<OperixViewer> {
    const viewer = await this.viewers.getViewer(userId);

    if (viewer.status !== UserStatus.ACTIVE) {
      throw accountNotActive();
    }

    return viewer;
  }

  private async resolveIdentity(
    sessionUserId: string,
  ): Promise<HandshakeResult> {
    let viewer: OperixViewer;

    try {
      viewer = await this.viewers.getViewer(sessionUserId);
    } catch (error) {
      if (error instanceof AppException) {
        return { ok: false, reason: 'AUTH_REQUIRED' };
      }

      throw error;
    }

    if (viewer.status !== UserStatus.ACTIVE) {
      return { ok: false, reason: 'ACCOUNT_NOT_ACTIVE' };
    }

    const response = await this.viewers.getViewerResponse(viewer.userId);

    return {
      ok: true,
      identity: {
        userId: viewer.userId,
        publicId: response.userId,
        role: viewer.role,
        status: viewer.status,
      },
    };
  }
}

export function accountNotActive(): AppException {
  return new AppException(
    HttpStatus.FORBIDDEN,
    CONNECT_ERROR_CODE.REALTIME_UNAUTHORIZED,
    'This connection is no longer authorized.',
  );
}

/** Better Auth's generated session type is conservative; narrow structurally. */
function readSessionUserId(session: unknown): string | null {
  if (typeof session !== 'object' || session === null || !('user' in session)) {
    return null;
  }

  const user = (session as { user?: unknown }).user;

  if (typeof user !== 'object' || user === null || !('id' in user)) {
    return null;
  }

  const id = (user as { id?: unknown }).id;

  return typeof id === 'string' && id.length > 0 ? id : null;
}
