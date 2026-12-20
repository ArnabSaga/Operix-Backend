import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { UserRole } from '../../../generated/prisma/enums';
import { TaskBulkController } from '../../../src/modules/task/task-bulk.controller';
import { OPERIX_REQUIRED_ROLES_METADATA_KEY } from '../../../src/shared/auth/auth-metadata.constant';

/**
 * Reads a prototype handler without taking an unbound method reference, which
 * would otherwise trip `@typescript-eslint/unbound-method`.
 */
function handler(target: object, name: string): object {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  if (!descriptor || typeof descriptor.value !== 'function') {
    throw new Error(`Handler ${name} is not defined on the controller.`);
  }
  return descriptor.value as object;
}

describe('TaskBulkController routing metadata', () => {
  const prototype = TaskBulkController.prototype;
  const preview = handler(prototype, 'previewRecipients');
  const create = handler(prototype, 'createBulkTask');

  it('registers the static recipients preview under tasks/bulk', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TaskBulkController)).toBe(
      'tasks/bulk',
    );
    expect(Reflect.getMetadata(PATH_METADATA, preview)).toBe('recipients');
    expect(Reflect.getMetadata(METHOD_METADATA, preview)).toBe(
      RequestMethod.GET,
    );
  });

  it('keeps the create command as the controller root POST', () => {
    expect(Reflect.getMetadata(PATH_METADATA, create)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, create)).toBe(
      RequestMethod.POST,
    );
  });

  it('allows both bulk commands only to Super Admins and Admins', () => {
    for (const method of [preview, create]) {
      expect(
        Reflect.getMetadata(OPERIX_REQUIRED_ROLES_METADATA_KEY, method),
      ).toEqual([UserRole.SUPER_ADMIN, UserRole.ADMIN]);
    }
  });
});
