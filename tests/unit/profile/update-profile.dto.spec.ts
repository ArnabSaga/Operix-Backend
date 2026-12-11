import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { UpdateProfileDto } from '../../../src/modules/profile/dto/update-profile.dto.js';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

function validateBody(body: unknown): Promise<UpdateProfileDto> {
  return pipe.transform(body, {
    type: 'body',
    metatype: UpdateProfileDto,
  }) as Promise<UpdateProfileDto>;
}

function responseMessage(error: unknown): string {
  const response = (error as { getResponse: () => unknown }).getResponse();
  return JSON.stringify(response);
}

describe('UpdateProfileDto', () => {
  it('accepts and trims the two permitted fields', async () => {
    await expect(
      validateBody({ name: '  Member A  ', designation: '  Reviewer  ' }),
    ).resolves.toEqual({
      name: 'Member A',
      designation: 'Reviewer',
    });
  });

  it('accepts an explicit null designation so the field can be cleared', async () => {
    await expect(validateBody({ designation: null })).resolves.toEqual({
      designation: null,
    });
  });

  it('accepts an empty body, which the service treats as a no-op', async () => {
    await expect(validateBody({})).resolves.toEqual({});
  });

  it('rejects a blank name after trimming', async () => {
    await expect(validateBody({ name: '   ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects a non-string name', async () => {
    await expect(validateBody({ name: 42 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects an over-long name and designation', async () => {
    await expect(
      validateBody({ name: 'a'.repeat(121) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      validateBody({ designation: 'a'.repeat(121) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects every restricted property instead of silently stripping it', async () => {
    const restrictedBodies = [
      { role: 'SUPER_ADMIN' },
      { status: 'SUSPENDED' },
      { employeeId: 'EMP-9999' },
      { email: 'attacker@operix.test' },
      { teamId: '0b0f1d2c-3a4b-4c5d-8e9f-001122334455' },
      { password: 'attacker-password' },
      { passwordSetupRequired: false },
      { name: 'Renamed', role: 'ADMIN' },
    ];

    for (const body of restrictedBodies) {
      let error: unknown;
      try {
        await validateBody(body);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(BadRequestException);
      const property = Object.keys(body).find((key) => key !== 'name');
      if (property) {
        expect(responseMessage(error)).toContain(property);
      }
    }
  });
});
