import type { AssignmentBlock } from './validations';

export interface PesosAG {
  /** Bloques de demanda que el constructor no pudo ubicar. */
  sinUbicar: number;
  /** Bloques ubicados, pero sin docente compatible. */
  sinDocente: number;
  /** Varianza de cargas en bloques, calculada por curso. */
  cargaPareja: number;
  /** Minutos ociosos de docentes y salones, sin contar descansos configurados. */
  huecos: number;
  /** Suma de salones adicionales atendidos por cada docente (a partir del segundo). */
  salonesPorDocente: number;
  /** Pérdida normalizada de puntaje por bloque respecto al mejor del curso. */
  puntajeEvaluacion: number;
}
export interface OpcionesAG {
  semilla?: number | string;
  poblacion?: number;
  generacionesEtapa1?: number;
  generacionesEtapa2?: number;
  torneo?: number;
  elitismo?: number;
  probCruce?: number;
  probMutacion?: number;
  paciencia?: number;
  dias?: readonly string[];
  respetarAsignaciones?: boolean;
  pesos?: Partial<PesosAG>;
}
export interface ParametrosAG {
  semilla: number | string;
  poblacion: number;
  generacionesEtapa1: number;
  generacionesEtapa2: number;
  torneo: number;
  elitismo: number;
  probCruce: number;
  probMutacion: number;
  paciencia: number;
  dias: readonly string[];
  respetarAsignaciones: boolean;
  pesos: PesosAG;
}
export interface BloqueGenerado extends AssignmentBlock {
  teacherId: string | null;
  cursoId: number;
  bloqueId: number;
  turnoId: number;
  grupoId: string;
  fijo: boolean;
}
export interface GrupoCurso {
  id: string;
  salonId: string;
  cursoId: number;
  cantidad: number;
}
export interface GrupoUbicado extends GrupoCurso {
  bloques: BloqueGenerado[];
}
export interface PlanSalones {
  fijos: BloqueGenerado[];
  grupos: GrupoUbicado[];
  sinUbicar: GrupoCurso[];
}
export type OrdenSalones = Record<string, string[]>;
/** Prioridad de docentes por curso/salón; los IDs de cada lista son del mismo curso. */
export type PreferenciasDocentes = Record<string, Record<string, string[]>>;
export interface MetricasAG {
  sinUbicar: number;
  sinDocente: number;
  cargaPareja: number;
  huecos: number;
  salonesPorDocente: number;
  puntajeEvaluacion: number;
}
export interface EvaluacionAG {
  costo: number;
  metricas: MetricasAG;
}
export interface EtapaAG {
  generaciones: number;
  evaluaciones: number;
  mejorCostoPorGeneracion: number[];
}
export interface ResultadoAG extends EvaluacionAG {
  parametros: ParametrosAG;
  factible: boolean;
  horarios: BloqueGenerado[];
  diagnosticos: {
    codigo: 'DEMANDA_SUPERA_CAPACIDAD';
    salonId: string;
    demanda: number;
    capacidadSemanal: number;
  }[];
  pendientes: {
    grupoId: string;
    salonId: string;
    cursoId: number;
    bloques: number;
    motivo: 'SIN_HUECO' | 'SIN_DOCENTE_COMPATIBLE';
  }[];
  etapas: { construccion: EtapaAG; docentes: EtapaAG };
}
