import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../../../generated/prisma/client.js';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { writeActivity } from '../../../shared/activity/activity-write.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';
import { runSerializableTransaction } from '../../../shared/database/serializable-transaction.js';
import { APP_ERROR_CODE } from '../../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import { MailService } from '../../../shared/mail/mail.service.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../../shared/pagination/pagination.helper.js';
import { TeamService } from '../../team/team.service.js';
import { ConnectSubscriptionService } from '../../connect/realtime/connect-subscription.service.js';
import { TeamRiskService } from '../../notification/team-risk.service.js';
import { AccountProvisioningService } from '../account-provisioning.service.js';
import {
  USER_MANAGEMENT_ACTIVITY,
  USER_MANAGEMENT_ERROR_CODE,
} from '../user-management.constant.js';
import type {
  PaginatedResponse,
  SafeUserResponse,
} from '../user-management.interface.js';
import { memberSelect } from './member.select.js';
import { mapSafeUser } from '../user-management.mapper.js';
import {
  buildManagedMemberWhere,
  buildMemberListWhere,
  buildMemberScopeWhere,
} from './member-scope.policy.js';
import type { CreateMemberDto } from './dto/create-member.dto.js';
import type { ListMembersQueryDto } from './dto/list-members-query.dto.js';
import type { TransferMemberDto } from './dto/transfer-member.dto.js';
import type { UpdateMemberDto } from './dto/update-member.dto.js';
import type { UpdateMemberStatusDto } from './dto/update-member-status.dto.js';

@Injectable()
export class MemberService {
  private readonly logger = new Logger(MemberService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioner: AccountProvisioningService,
    private readonly teamService: TeamService,
    private readonly mailService: MailService,
    private readonly connectSubscriptions: ConnectSubscriptionService,
    private readonly teamRiskService?: TeamRiskService,
  ) {}

  async createMember(
    viewer: OperixViewer,
    dto: CreateMemberDto,
  ): Promise<SafeUserResponse> {
    const member = await this.provisioner.provisionAccount({
      name: dto.name,
      email: dto.email,
      initialPassword: dto.initialPassword,
      employeeId: dto.employeeId ?? null,
      designation: dto.designation ?? null,
      role: UserRole.MEMBER,
    });

    try {
      await this.prisma.$transaction(async (tx) => {
        await writeActivity(tx, {
          actorId: viewer.userId,
          action: USER_MANAGEMENT_ACTIVITY.MEMBER_CREATED,
          entityType: 'USER',
          entityId: member.id,
          metadata: {
            memberId: member.id,
          },
        });
      });
    } catch (error) {
      await this.provisioner.cleanupCreatedUser(member.id);
      throw error;
    }

    try {
      await this.mailService.sendWelcomeUserEmail({
        userId: member.id,
        recipientName: member.name,
        accountEmail: member.email,
        role: 'MEMBER',
      });
    } catch (error) {
      this.logger.warn('Member Welcome email failed.', {
        userId: member.id,
        errorName: getErrorName(error),
      });
    }

    return mapSafeUser(member);
  }

  async listMembers(
    viewer: OperixViewer,
    query: ListMembersQueryDto,
  ): Promise<PaginatedResponse<SafeUserResponse>> {
    const normalized = normalizePagination(query);
    const where = buildMemberListWhere(viewer, query.teamId);

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: memberSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: normalized.skip,
        take: normalized.take,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data: data.map(mapSafeUser),
      meta: createPaginationMeta({
        page: normalized.page,
        limit: normalized.limit,
        total,
      }),
    };
  }

  async getMember(
    viewer: OperixViewer,
    memberId: string,
  ): Promise<SafeUserResponse> {
    const member = await this.prisma.user.findFirst({
      where: {
        publicId: memberId,
        ...buildMemberScopeWhere(viewer),
      },
      select: memberSelect,
    });

    if (!member) {
      throw this.memberNotFound();
    }

    return mapSafeUser(member);
  }

  async updateMember(
    viewer: OperixViewer,
    memberId: string,
    dto: UpdateMemberDto,
  ): Promise<SafeUserResponse> {
    if (viewer.role === UserRole.ADMIN && dto.employeeId !== undefined) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.FORBIDDEN,
        'You do not have access to modify this field.',
      );
    }

    try {
      return await runSerializableTransaction(this.prisma, async (tx) => {
        // Authorization is resolved *inside* the transaction against the live
        // Team administration relationship, never against the viewer's
        // request-start Team snapshot. A Team reassignment or a Member transfer
        // that committed before this read therefore yields MEMBER_NOT_FOUND
        // instead of an authorized-looking write, and serializable isolation
        // keeps the read, the write and the Activity row in one serial order.
        const memberRecord = await tx.user.findFirst({
          where: { publicId: memberId, ...buildManagedMemberWhere(viewer) },
          select: memberSelect,
        });
        if (!memberRecord) throw this.memberNotFound();

        const member = mapSafeUser(memberRecord);
        const data =
          viewer.role === UserRole.SUPER_ADMIN
            ? {
                name: dto.name,
                employeeId: dto.employeeId,
                designation: dto.designation,
              }
            : {
                name: dto.name,
                designation: dto.designation,
              };
        const updateData = Object.fromEntries(
          Object.entries(data).filter(([, value]) => value !== undefined),
        ) as Pick<UpdateMemberDto, 'name' | 'employeeId' | 'designation'>;

        if (
          Object.keys(updateData).length === 0 ||
          isNoOp(member, updateData)
        ) {
          return member;
        }

        const updated = await tx.user.update({
          where: { id: memberRecord.id },
          data: updateData,
          select: memberSelect,
        });

        await writeActivity(tx, {
          actorId: viewer.userId,
          action: USER_MANAGEMENT_ACTIVITY.MEMBER_UPDATED,
          entityType: 'USER',
          entityId: memberRecord.id,
          metadata: {
            memberId,
          },
        });

        return mapSafeUser(updated);
      });
    } catch (error) {
      throw mapMemberConflict(error);
    }
  }

  async updateMemberStatus(
    viewer: OperixViewer,
    memberId: string,
    dto: UpdateMemberStatusDto,
  ): Promise<SafeUserResponse> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const member = await tx.user.findFirst({
        where: {
          publicId: memberId,
          role: UserRole.MEMBER,
        },
        select: memberSelect,
      });

      if (!member) {
        throw this.memberNotFound();
      }

      if (member.status === dto.status) {
        return {
          response: mapSafeUser(member),
          memberId: member.id,
          revoked: false,
        };
      }

      const updated = await tx.user.update({
        where: { id: member.id },
        data: {
          status: dto.status,
        },
        select: memberSelect,
      });

      await writeActivity(tx, {
        actorId: viewer.userId,
        action: USER_MANAGEMENT_ACTIVITY.MEMBER_STATUS_CHANGED,
        entityType: 'USER',
        entityId: member.id,
        metadata: {
          memberId,
          previousStatus: member.status,
          newStatus: dto.status,
        },
      });

      return {
        response: mapSafeUser(updated),
        memberId: member.id,
        revoked: dto.status !== UserStatus.ACTIVE,
      };
    });

    // Reject new connections is guaranteed by the handshake status check; this
    // closes the connections that already exist.
    if (outcome.revoked) {
      await this.connectSubscriptions.revokeUser(outcome.memberId);
    }
    if (this.teamRiskService) {
      await this.teamRiskService.reconcile().catch((error: unknown) => {
        this.logger.warn('Team risk reconciliation failed.', {
          eventId: outcome.memberId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }

    return outcome.response;
  }

  transferMember(
    viewer: OperixViewer,
    memberId: string,
    dto: TransferMemberDto,
  ) {
    return this.teamService.transferMember(viewer, memberId, dto.targetTeamId);
  }

  private memberNotFound(): AppException {
    return new AppException(
      HttpStatus.NOT_FOUND,
      USER_MANAGEMENT_ERROR_CODE.MEMBER_NOT_FOUND,
      'Member not found.',
    );
  }
}

function getErrorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function isNoOp(
  current: SafeUserResponse,
  update: Pick<UpdateMemberDto, 'name' | 'employeeId' | 'designation'>,
): boolean {
  return Object.entries(update).every(
    ([key, value]) => current[key as keyof SafeUserResponse] === value,
  );
}

function mapMemberConflict(error: unknown): Error {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return new AppException(
      HttpStatus.CONFLICT,
      USER_MANAGEMENT_ERROR_CODE.EMPLOYEE_ID_ALREADY_EXISTS,
      'Employee ID already exists.',
    );
  }

  return error instanceof Error ? error : new Error('Unexpected error.');
}
