import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { UserRole } from '../../../generated/prisma/enums';
import { ConnectController } from '../../../src/modules/connect/connect.controller';
import type { ConnectSummaryService } from '../../../src/modules/connect/connect-summary.service';
import {
  CONNECT_SUMMARY_RATE_TTL_MS,
  CONNECT_SUMMARY_REQUESTS_PER_HOUR,
} from '../../../src/modules/connect/connect-summary.constant';
import { AccountStatusGuard } from '../../../src/shared/auth/account-status.guard';
import { OPERIX_REQUIRED_ROLES_METADATA_KEY } from '../../../src/shared/auth/auth-metadata.constant';
import { OperixRoleGuard } from '../../../src/shared/auth/operix-role.guard';
import { ViewerContextGuard } from '../../../src/shared/auth/viewer-context.guard';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { OperixUserThrottlerGuard } from '../../../src/shared/rate-limit/operix-user-throttler.guard';
import { OPERIX_USER_THROTTLED_METADATA_KEY } from '../../../src/shared/rate-limit/user-throttled.decorator';

const jestApi = import.meta.jest;

const THROTTLER_LIMIT_METADATA_KEY = 'THROTTLER:LIMITdefault';
const THROTTLER_TTL_METADATA_KEY = 'THROTTLER:TTLdefault';

function summaryHandler(): object {
  const handlers = ConnectController.prototype as unknown as {
    summarizeConversation: object;
  };

  return handlers.summarizeConversation;
}

describe('ConnectController summary route contract', () => {
  it('is mounted on the connect surface under a conversation id', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ConnectController)).toBe(
      'connect',
    );
    expect(Reflect.getMetadata(PATH_METADATA, summaryHandler())).toBe(
      'conversations/:conversationId/summary',
    );
  });

  it('is a POST endpoint', () => {
    expect(Reflect.getMetadata(METHOD_METADATA, summaryHandler())).toBe(
      RequestMethod.POST,
    );
  });

  it('adds the per-user throttle guard after the class guards', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ConnectController)).toEqual([
      ViewerContextGuard,
      AccountStatusGuard,
      OperixRoleGuard,
    ]);
    expect(Reflect.getMetadata(GUARDS_METADATA, summaryHandler())).toEqual([
      OperixUserThrottlerGuard,
    ]);
  });

  it('permits every authenticated Connect role', () => {
    expect(
      Reflect.getMetadata(
        OPERIX_REQUIRED_ROLES_METADATA_KEY,
        ConnectController,
      ),
    ).toEqual([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER]);
  });

  it('caps summaries to five requests per user per hour', () => {
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT_METADATA_KEY, summaryHandler()),
    ).toBe(CONNECT_SUMMARY_REQUESTS_PER_HOUR);
    expect(
      Reflect.getMetadata(THROTTLER_TTL_METADATA_KEY, summaryHandler()),
    ).toBe(CONNECT_SUMMARY_RATE_TTL_MS);
  });

  it('exempts the route from the address-keyed global guard', () => {
    expect(
      Reflect.getMetadata(OPERIX_USER_THROTTLED_METADATA_KEY, summaryHandler()),
    ).toBe(true);
  });
});

describe('ConnectController summary delegation', () => {
  it('forwards the viewer, public conversation id and DTO', () => {
    const summarizeConversation = jestApi.fn().mockResolvedValue({});
    const summaries = {
      summarizeConversation,
    } as unknown as ConnectSummaryService;
    const controller = new ConnectController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      summaries,
    );
    const viewer = {
      userId: 'member-a',
      role: UserRole.MEMBER,
      status: 'ACTIVE',
      scope: { type: 'MEMBER', teamId: 'team-a' },
    } as unknown as OperixViewer;
    const dto = { range: 'LAST_50' as const };

    void controller.summarizeConversation(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      dto,
    );

    expect(summarizeConversation).toHaveBeenCalledWith(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      dto,
    );
  });
});
