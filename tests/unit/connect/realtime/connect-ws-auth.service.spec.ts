import { HttpStatus } from '@nestjs/common';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import { ConnectWsAuthService } from '../../../../src/modules/connect/realtime/connect-ws-auth.service';
import { AppException } from '../../../../src/shared/errors/app.exception';

const jestApi = import.meta.jest;

function createHarness() {
  const getSession = jestApi.fn<() => Promise<unknown>>(() =>
    Promise.resolve(null),
  );
  const getViewer = jestApi.fn<() => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );
  const getViewerResponse = jestApi.fn<() => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );
  const auth = { api: { getSession } };
  const viewers = { getViewer, getViewerResponse };
  const service = new ConnectWsAuthService(auth as never, viewers as never);

  return { service, auth, viewers };
}

describe('ConnectWsAuthService', () => {
  it('rejects a handshake without a session cookie', async () => {
    const { service } = createHarness();

    await expect(service.authenticate({ cookie: '' })).resolves.toEqual({
      ok: false,
      reason: 'AUTH_REQUIRED',
    });
  });

  it('rejects a session whose account no longer exists', async () => {
    const { service, auth, viewers } = createHarness();
    auth.api.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    viewers.getViewer.mockRejectedValue(
      new AppException(HttpStatus.UNAUTHORIZED, 'AUTH_REQUIRED', 'no'),
    );

    await expect(service.authenticate({})).resolves.toEqual({
      ok: false,
      reason: 'AUTH_REQUIRED',
    });
  });

  it('rejects an INACTIVE or SUSPENDED account', async () => {
    const { service, auth, viewers } = createHarness();
    auth.api.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    viewers.getViewer.mockResolvedValue({
      userId: 'user-1',
      role: UserRole.MEMBER,
      status: UserStatus.SUSPENDED,
      scope: { type: 'MEMBER', teamId: null },
    });

    await expect(service.authenticate({})).resolves.toEqual({
      ok: false,
      reason: 'ACCOUNT_NOT_ACTIVE',
    });
  });

  it('resolves the public identity for an ACTIVE account', async () => {
    const { service, auth, viewers } = createHarness();
    auth.api.getSession.mockResolvedValue({ user: { id: 'internal-1' } });
    viewers.getViewer.mockResolvedValue({
      userId: 'internal-1',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      scope: { type: 'MEMBER', teamId: null },
    });
    viewers.getViewerResponse.mockResolvedValue({
      userId: 'public-1',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      scope: { type: 'MEMBER', teamId: null },
    });

    await expect(service.authenticate({})).resolves.toEqual({
      ok: true,
      identity: {
        userId: 'internal-1',
        publicId: 'public-1',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    });
  });

  it('refreshes the viewer for an event and rejects a non-active account', async () => {
    const { service, viewers } = createHarness();
    viewers.getViewer.mockResolvedValue({
      userId: 'internal-1',
      role: UserRole.MEMBER,
      status: UserStatus.INACTIVE,
      scope: { type: 'MEMBER', teamId: null },
    });

    await expect(
      service.resolveActiveViewer('internal-1'),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.REALTIME_UNAUTHORIZED },
    });
  });

  it('returns null from revalidation when the session expired', async () => {
    const { service } = createHarness();

    await expect(service.revalidate({})).resolves.toBeNull();
  });
});
