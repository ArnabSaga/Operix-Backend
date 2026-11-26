import { HttpStatus, RequestMethod } from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { UserRole } from '../../../generated/prisma/enums';
import { TaskController } from '../../../src/modules/task/task.controller';
import { OPERIX_REQUIRED_ROLES_METADATA_KEY } from '../../../src/shared/auth/auth-metadata.constant';

/** Reads a prototype handler without taking an unbound method reference. */
function handler(target: object, name: string): object {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  if (!descriptor || typeof descriptor.value !== 'function') {
    throw new Error(`Handler ${name} is not defined on the controller.`);
  }
  return descriptor.value as object;
}

describe('TaskController release routing metadata', () => {
  const prototype = TaskController.prototype;
  const release = handler(prototype, 'releaseTask');

  it('registers POST /tasks/:taskId/release', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TaskController)).toBe('tasks');
    expect(Reflect.getMetadata(PATH_METADATA, release)).toBe(':taskId/release');
    expect(Reflect.getMetadata(METHOD_METADATA, release)).toBe(
      RequestMethod.POST,
    );
  });

  it('answers 200 with the updated Task', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, release)).toBe(
      HttpStatus.OK,
    );
  });

  it('allows every authenticated Task role so the ownership rule decides', () => {
    expect(
      Reflect.getMetadata(OPERIX_REQUIRED_ROLES_METADATA_KEY, release),
    ).toEqual([UserRole.ADMIN, UserRole.MEMBER, UserRole.SUPER_ADMIN]);
  });
});
