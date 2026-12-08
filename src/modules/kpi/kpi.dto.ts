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
import { KpiTargetMetric } from '../../../generated/prisma/enums.js';

const monthPattern = /^(20[0-9]{2})-(0[1-9]|1[0-2])$/;

export class ReadKpiWorkspaceDto {
  @IsOptional()
  @Matches(monthPattern)
  period?: string;

  @IsOptional()
  @IsUUID()
  teamId?: string;
}

export class CreateKpiObjectiveDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(1, 120)
  title!: string;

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

export class SetKpiTargetDto {
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @Matches(monthPattern)
  period!: string;

  @IsEnum(KpiTargetMetric)
  metric!: KpiTargetMetric;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  target!: number;
}
