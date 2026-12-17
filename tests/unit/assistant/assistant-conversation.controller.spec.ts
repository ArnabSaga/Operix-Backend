import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { UserRole } from '../../../generated/prisma/enums';
import { AssistantConversationController } from '../../../src/modules/assistant/assistant-conversation.controller';
import type { AssistantConversationService } from '../../../src/modules/assistant/assistant-conversation.service';
import { OPERIX_REQUIRED_ROLES_METADATA_KEY } from '../../../src/shared/auth/auth-metadata.constant';
import { AccountStatusGuard } from '../../../src/shared/auth/account-status.guard';
import { OperixRoleGuard } from '../../../src/shared/auth/operix-role.guard';
import { ViewerContextGuard } from '../../../src/shared/auth/viewer-context.guard';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { OperixUserThrottlerGuard } from '../../../src/shared/rate-limit/operix-user-throttler.guard';
import { OPERIX_USER_THROTTLED_METADATA_KEY } from '../../../src/shared/rate-limit/user-throttled.decorator';

const LIMIT = 'THROTTLER:LIMITdefault';
const TTL = 'THROTTLER:TTLdefault';

function handler(name: string): object {
  return (
    AssistantConversationController.prototype as unknown as Record<
      string,
      object
    >
  )[name]!;
}

describe('AssistantConversationController', () => {
  it('uses the assistant conversations route, guard order, all roles and a user-scoped send throttle', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AssistantConversationController),
    ).toBe('assistant/conversations');
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AssistantConversationController),
    ).toEqual([
      ViewerContextGuard,
      AccountStatusGuard,
      OperixRoleGuard,
      OperixUserThrottlerGuard,
    ]);
    expect(
      Reflect.getMetadata(
        OPERIX_REQUIRED_ROLES_METADATA_KEY,
        AssistantConversationController,
      ),
    ).toEqual([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER]);
    expect(Reflect.getMetadata(LIMIT, handler('sendMessage'))).toBe(10);
    expect(Reflect.getMetadata(TTL, handler('sendMessage'))).toBe(60_000);
    expect(
      Reflect.getMetadata(
        OPERIX_USER_THROTTLED_METADATA_KEY,
        handler('sendMessage'),
      ),
    ).toBe(true);
  });

  it('forwards only the authenticated viewer, public id and validated DTO', () => {
    const conversations = {
      createConversation: import.meta.jest.fn(),
      listConversations: import.meta.jest.fn(),
      getConversation: import.meta.jest.fn(),
      renameConversation: import.meta.jest.fn(),
      deleteConversation: import.meta.jest.fn(),
      listMessages: import.meta.jest.fn(),
      sendMessage: import.meta.jest.fn(),
    };
    const controller = new AssistantConversationController(
      conversations as unknown as AssistantConversationService,
    );
    const viewer = {
      userId: 'viewer-db',
      role: UserRole.MEMBER,
    } as OperixViewer;
    const publicId = '0f9c1b0e-3c57-4c62-9f6b-2c6f6a3d5e11';

    void controller.create(viewer, { title: 'Review' });
    void controller.list(viewer, { page: 1, limit: 20 });
    void controller.get(viewer, publicId);
    void controller.rename(viewer, publicId, { title: 'Renamed' });
    void controller.remove(viewer, publicId, { confirm: true });
    void controller.listMessages(viewer, publicId, { page: 2, limit: 10 });
    void controller.sendMessage(viewer, publicId, { content: 'Show my Tasks' });

    expect(conversations.createConversation).toHaveBeenCalledWith(viewer, {
      title: 'Review',
    });
    expect(conversations.listConversations).toHaveBeenCalledWith(viewer, {
      page: 1,
      limit: 20,
    });
    expect(conversations.getConversation).toHaveBeenCalledWith(
      viewer,
      publicId,
    );
    expect(conversations.renameConversation).toHaveBeenCalledWith(
      viewer,
      publicId,
      { title: 'Renamed' },
    );
    expect(conversations.deleteConversation).toHaveBeenCalledWith(
      viewer,
      publicId,
      { confirm: true },
    );
    expect(conversations.listMessages).toHaveBeenCalledWith(viewer, publicId, {
      page: 2,
      limit: 10,
    });
    expect(conversations.sendMessage).toHaveBeenCalledWith(viewer, publicId, {
      content: 'Show my Tasks',
    });
  });
});
