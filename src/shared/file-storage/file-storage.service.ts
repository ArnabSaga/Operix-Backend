import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ApplicationConfiguration } from '../../config/configuration.js';
import { APP_ERROR_CODE } from '../errors/app-error-code.constant.js';
import { AppException } from '../errors/app.exception.js';
import {
  ALLOWED_FILE_MIME_TYPES,
  FILE_STORAGE_ADAPTER,
  MAX_ATTACHMENT_FILES,
  MAX_FILE_SIZE_BYTES,
} from './file-storage.constant.js';
import type {
  FileStorageAdapter,
  FileStorageCapabilities,
  StorageDownload,
  UploadedStoredFile,
  ValidatedUploadFile,
} from './file-storage.interface.js';
import { validateUploadFiles } from './file-validation.js';

@Injectable()
export class FileStorageService {
  private readonly logger = new Logger(FileStorageService.name);

  constructor(
    private readonly configService: ConfigService<
      ApplicationConfiguration,
      true
    >,
    @Inject(FILE_STORAGE_ADAPTER)
    private readonly adapter: FileStorageAdapter,
  ) {}

  isEnabled(): boolean {
    return this.configService.get('fileStorage', { infer: true }).enabled;
  }

  getCapabilities(): FileStorageCapabilities {
    return {
      enabled: this.isEnabled(),
      maxFiles: MAX_ATTACHMENT_FILES,
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
      allowedMimeTypes: [...ALLOWED_FILE_MIME_TYPES].sort(),
    };
  }

  assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        APP_ERROR_CODE.FILE_STORAGE_UNAVAILABLE,
        'File storage is unavailable.',
      );
    }
  }

  async validateFiles(
    files: Express.Multer.File[] | undefined,
    options: { requireAtLeastOne: boolean },
  ): Promise<ValidatedUploadFile[]> {
    return validateUploadFiles(files, options);
  }

  async uploadValidatedFiles(
    files: ValidatedUploadFile[],
    folder: string,
  ): Promise<UploadedStoredFile[]> {
    this.assertEnabled();

    const uploaded: UploadedStoredFile[] = [];

    try {
      for (const file of files) {
        const stored = await this.adapter.upload({ file, folder });
        uploaded.push({
          ...file,
          storageKey: stored.storageKey,
        });
      }
    } catch (error) {
      this.logger.warn(
        `File provider upload failed: ${describeStorageError(error)}`,
      );
      await this.destroyUploadedBestEffort(uploaded, 'partial upload cleanup');
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        APP_ERROR_CODE.FILE_STORAGE_UNAVAILABLE,
        'File storage is unavailable.',
      );
    }

    return uploaded;
  }

  async destroy(storageKey: string): Promise<void> {
    this.assertEnabled();
    await this.adapter.destroy(storageKey);
  }

  async destroyUploadedBestEffort(
    files: { storageKey: string }[],
    context: string,
  ): Promise<void> {
    for (const file of files) {
      try {
        await this.adapter.destroy(file.storageKey);
      } catch (error) {
        this.logger.warn(
          `File cleanup failed during ${context}: ${getErrorMessage(error)}`,
        );
      }
    }
  }

  async download(storageKey: string): Promise<StorageDownload> {
    this.assertEnabled();

    try {
      return await this.adapter.download(storageKey);
    } catch (error) {
      this.logger.warn(
        `File provider download failed: ${describeStorageError(error)}`,
      );
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        APP_ERROR_CODE.FILE_STORAGE_UNAVAILABLE,
        'File storage is unavailable.',
      );
    }
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown storage error';
}

/**
 * Provider failures can carry request URLs or account details. Log only the
 * error class plus numeric HTTP/status fields so no credential or signed URL
 * reaches application logs.
 */
function describeStorageError(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'UnknownStorageError';
  }
  const candidate = error as Error & {
    http_code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
  };
  const status =
    typeof candidate.http_code === 'number'
      ? candidate.http_code
      : typeof candidate.status === 'number'
        ? candidate.status
        : typeof candidate.statusCode === 'number'
          ? candidate.statusCode
          : null;
  const code =
    typeof candidate.code === 'string' || typeof candidate.code === 'number'
      ? String(candidate.code)
      : null;
  return [error.name, status !== null ? `status=${status}` : null, code]
    .filter((part): part is string => Boolean(part))
    .join(' ');
}
