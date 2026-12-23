import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import {
  KpiTargetCadence,
  KpiTargetMetric,
} from '../../../generated/prisma/enums.js';

const monthPattern = /^(20[0-9]{2})-(0[1-9]|1[0-2])$/;
const periodPattern =
  /^(20[0-9]{2})-(0[1-9]|1[0-2])$|^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$/;
const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ReadKpiWorkspaceDto {
  @IsOptional()
  @Matches(monthPattern)
  period?: string;

  @IsOptional()
  @IsUUID()
  teamId?: string;
}

export class ReadKpiPeriodDto {
  @IsOptional()
  @IsEnum(KpiTargetCadence)
  cadence?: KpiTargetCadence;

  @IsOptional()
  @Matches(periodPattern)
  period?: string;

  @IsOptional()
  @IsUUID()
  teamId?: string;
}

export class CreateKpiObjectiveDto {
  @Transform(trimString)
  @IsString()
  @Length(1, 120)
  title!: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(0, 2000)
  description?: string | null;

  @IsOptional()
  @IsUUID()
  teamId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((id: unknown) =>
    typeof id === 'string' ? id.toLowerCase() : id,
  )
  @IsUUID(undefined, { each: true })
  taskIds!: string[];
}

export class UpdateKpiObjectiveDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, 120)
  title?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(0, 2000)
  description?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((id: unknown) =>
    typeof id === 'string' ? id.toLowerCase() : id,
  )
  @IsUUID(undefined, { each: true })
  taskIds?: string[];
}

export class SetKpiTargetDto {
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @Matches(periodPattern)
  period!: string;

  @IsOptional()
  @IsEnum(KpiTargetCadence)
  cadence?: KpiTargetCadence;

  @IsEnum(KpiTargetMetric)
  metric!: KpiTargetMetric;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  target!: number;
}
