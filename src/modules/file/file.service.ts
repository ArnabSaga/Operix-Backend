import { HttpStatus, Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import type { FileStorageCapabilities } from '../../shared/file-storage/file-storage.interface.js';
import { FileStorageService } from '../../shared/file-storage/file-storage.service.js';
import { buildSubmissionScopeWhere } from '../submission/policies/submission-scope.policy.js';
import { buildTaskArtifactScopeWhere } from '../task/policies/task-scope.policy.js';
import { buildDocumentScopeWhere } from '../document/policies/document-scope.policy.js';

export interface AuthorizedFileDownload {
  stream: Readable;
  mimeType: string;
  originalName: string;
}

@Injectable()
export class FileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: FileStorageService,
  ) {}

  getCapabilities(): FileStorageCapabilities {
    return this.storage.getCapabilities();
  }

  async downloadFile(
    viewer: OperixViewer,
    fileId: string,
  ): Promise<AuthorizedFileDownload> {
    const file = await this.prisma.fileAsset.findUnique({
      where: {
        publicId: fileId,
      },
      select: {
        id: true,
        originalName: true,
        mimeType: true,
        storageKey: true,
        taskAttachments: {
          select: {
            taskId: true,
          },
        },
        submissionAttachments: {
          select: {
            submissionId: true,
          },
        },
      },
    });

    if (!file) {
      throw this.fileNotFound();
    }

    const authorized = await this.canReadFileParent(viewer, file);

    if (!authorized) {
      throw this.fileNotFound();
    }

    const download = await this.storage.download(file.storageKey);

    return {
      stream: download.stream,
      mimeType: file.mimeType,
      originalName: file.originalName,
    };
  }

  private async canReadFileParent(
    viewer: OperixViewer,
    file: {
      id: string;
      taskAttachments: { taskId: string }[];
      submissionAttachments: { submissionId: string }[];
    },
  ): Promise<boolean> {
    for (const attachment of file.taskAttachments) {
      const task = await this.prisma.task.findFirst({
        where: {
          id: attachment.taskId,
          AND: [buildTaskArtifactScopeWhere(viewer)],
        },
        select: {
          id: true,
        },
      });

      if (task) {
        return true;
      }
    }

    for (const attachment of file.submissionAttachments) {
      const submission = await this.prisma.taskSubmission.findFirst({
        where: {
          id: attachment.submissionId,
          AND: [buildSubmissionScopeWhere(viewer)],
        } satisfies Prisma.TaskSubmissionWhereInput,
        select: {
          id: true,
        },
      });

      if (submission) {
        return true;
      }
    }

    return this.canReadFileThroughDocuments(viewer, file.id);
  }

  /**
   * Document-library authorization branch. Evaluated only after the existing
   * Task and Submission parent checks, so it can only grant additional
   * access, never revoke it. The shared Documents predicate already requires
   * a legitimate operational source, so orphan FileAsset rows stay excluded.
   */
  private async canReadFileThroughDocuments(
    viewer: OperixViewer,
    fileId: string,
  ): Promise<boolean> {
    const document = await this.prisma.fileAsset.findFirst({
      where: {
        id: fileId,
        AND: [buildDocumentScopeWhere(viewer)],
      },
      select: {
        id: true,
      },
    });

    return document !== null;
  }

  private fileNotFound(): AppException {
    return new AppException(
      HttpStatus.NOT_FOUND,
      APP_ERROR_CODE.FILE_NOT_FOUND,
      'File not found.',
    );
  }
}
