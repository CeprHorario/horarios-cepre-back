import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateBy,
  ValidateNested,
} from 'class-validator';
import { DIAS_ACADEMICOS } from './ag.params';
import type { OpcionesAG, PesosAG } from './ag.types';

class PesosGeneracionDto implements Partial<PesosAG> {
  @IsOptional() @IsNumber() @Min(0) sinUbicar?: number;
  @IsOptional() @IsNumber() @Min(0) sinDocente?: number;
  @IsOptional() @IsNumber() @Min(0) cargaPareja?: number;
  @IsOptional() @IsNumber() @Min(0) huecos?: number;
  @IsOptional() @IsNumber() @Min(0) salonesPorDocente?: number;
  @IsOptional() @IsNumber() @Min(0) puntajeEvaluacion?: number;
}
export class CrearGeneracionDto implements OpcionesAG {
  @IsOptional()
  @ValidateBy({
    name: 'semilla',
    validator: {
      validate: (value: unknown) =>
        (typeof value === 'number' && Number.isSafeInteger(value)) ||
        (typeof value === 'string' && value.length > 0 && value.length <= 128),
      defaultMessage: () => 'Semilla inválida',
    },
  })
  semilla?: number | string;
  @IsOptional() @IsInt() @Min(2) @Max(200) poblacion?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2000) generacionesEtapa1?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2000) generacionesEtapa2?: number;
  @IsOptional() @IsInt() @Min(2) @Max(200) torneo?: number;
  @IsOptional() @IsInt() @Min(1) @Max(199) elitismo?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) probCruce?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) probMutacion?: number;
  @IsOptional() @IsInt() @Min(1) @Max(2000) paciencia?: number;
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(DIAS_ACADEMICOS, { each: true })
  dias?: string[];
  @IsOptional() @IsBoolean() respetarAsignaciones?: boolean;
  @IsOptional()
  @ValidateNested()
  @Type(() => PesosGeneracionDto)
  pesos?: PesosGeneracionDto;
  @IsOptional() @IsInt() @Min(1) @Max(300000) timeoutMs?: number;
}
