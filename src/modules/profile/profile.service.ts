import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { writeActivity } from '../../shared/activity/activity-write.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { PROFILE_ACTIVITY } from './profile.constant.js';
import type { UserProfileResponse } from './profile.interface.js';
import { mapUserProfile } from './profile.mapper.js';
import { profileSelect } from './profile.select.js';
import type { UpdateProfileDto } from './dto/update-profile.dto.js';

interface ProfileUpdateData {
  name?: string;
  designation?: string | null;
}

@Injectable()
export class ProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(viewer: OperixViewer): Promise<UserProfileResponse> {
    // `viewer.userId` is the private User id resolved by ViewerContextGuard
    // from the live session. There is no caller-supplied subject, so another
    // user's profile cannot be requested through this route.
    const profile = await this.prisma.user.findUnique({
      where: { id: viewer.userId },
      select: profileSelect,
    });

    if (!profile) {
      throw this.authenticationRequired();
    }

    return mapUserProfile(profile);
  }

  async updateProfile(
    viewer: OperixViewer,
    dto: UpdateProfileDto,
  ): Promise<UserProfileResponse> {
    // Defensive allowlist: the DTO already rejects undeclared properties, but
    // the write payload is rebuilt here from the two permitted fields so no
    // extra runtime key can ever reach Prisma.
    const updateData = buildProfileUpdate(dto);

    return this.prisma.$transaction(async (tx) => {
      const current = await tx.user.findUnique({
        where: { id: viewer.userId },
        select: profileSelect,
      });

      if (!current) {
        throw this.authenticationRequired();
      }

      if (Object.keys(updateData).length === 0 || isNoOp(current, updateData)) {
        return mapUserProfile(current);
      }

      const updated = await tx.user.update({
        where: { id: current.id },
        data: updateData,
        select: profileSelect,
      });

      await writeActivity(tx, {
        actorId: viewer.userId,
        action: PROFILE_ACTIVITY.UPDATED,
        entityType: 'USER',
        entityId: current.id,
        metadata: {
          changedFields: Object.keys(updateData),
        },
      });

      return mapUserProfile(updated);
    });
  }

  private authenticationRequired(): AppException {
    return new AppException(
      HttpStatus.UNAUTHORIZED,
      APP_ERROR_CODE.AUTH_REQUIRED,
      'Authentication required.',
    );
  }
}

function buildProfileUpdate(dto: UpdateProfileDto): ProfileUpdateData {
  const data: ProfileUpdateData = {};

  if (dto.name !== undefined) {
    data.name = dto.name;
  }

  if (dto.designation !== undefined) {
    data.designation = dto.designation;
  }

  return data;
}

function isNoOp(
  current: { name: string; designation: string | null },
  update: ProfileUpdateData,
): boolean {
  return Object.entries(update).every(([key, value]) => {
    return current[key as keyof typeof current] === value;
  });
}
