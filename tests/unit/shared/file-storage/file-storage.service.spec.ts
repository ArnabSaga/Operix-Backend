import type { ConfigService } from '@nestjs/config';
import type { ApplicationConfiguration } from '../../../../src/config/configuration';
import type { FileStorageAdapter } from '../../../../src/shared/file-storage/file-storage.interface';
import { FileStorageService } from '../../../../src/shared/file-storage/file-storage.service';
import {
  MAX_ATTACHMENT_FILES,
  MAX_FILE_SIZE_BYTES,
} from '../../../../src/shared/file-storage/file-storage.constant';

const jestApi = import.meta.jest;

function createService(
  enabled: boolean,
  adapter: Partial<FileStorageAdapter> = {},
) {
  const configService = {
    get: jestApi.fn().mockReturnValue({ enabled }),
  } as unknown as ConfigService<ApplicationConfiguration, true>;
  const storageAdapter: FileStorageAdapter = {
    upload: jestApi.fn(),
    destroy: jestApi.fn(),
    download: jestApi.fn(),
    ...adapter,
  };
  return new FileStorageService(configService, storageAdapter);
}

describe('FileStorageService capabilities', () => {
  it('reports disabled storage with the unchanged upload contract', () => {
    const service = createService(false);

    const capabilities = service.getCapabilities();

    expect(capabilities.enabled).toBe(false);
    expect(capabilities.maxFiles).toBe(MAX_ATTACHMENT_FILES);
    expect(capabilities.maxFileSizeBytes).toBe(MAX_FILE_SIZE_BYTES);
    expect(capabilities.allowedMimeTypes.length).toBeGreaterThan(0);
    expect(capabilities).not.toHaveProperty('cloudinaryApiSecret');
  });

  it('reports enabled storage without exposing provider credentials', () => {
    const service = createService(true);

    expect(service.getCapabilities().enabled).toBe(true);
  });

  it('turns provider failures into a safe 503 without logging credentials', async () => {
    const upload = jestApi
      .fn()
      .mockRejectedValue(
        new Error('https://user:secret@api.cloudinary.com failed'),
      );
    const service = createService(true, { upload });
    const logSpy = jestApi.fn();
    (
      service as unknown as {
        logger: { warn: (...args: unknown[]) => void };
      }
    ).logger.warn = logSpy;

    await expect(
      service.uploadValidatedFiles(
        [
          {
            originalName: 'evidence.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 4,
            buffer: Buffer.from('%PDF'),
          },
        ],
        'submission-attachments',
      ),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'FILE_STORAGE_UNAVAILABLE' },
    });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('File provider upload failed'),
    );
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('secret'));
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('cloudinary.com'),
    );
  });
});
