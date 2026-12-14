import type { AssignmentBlock } from './validations';
import type { TimeInterval } from './intervals';

/** Snapshot del proceso: datos del dominio, sin clientes ORM ni entidades vivas. */
export interface Instancia {
  readonly proceso: {
    readonly id: number;
    readonly schema: string;
    readonly nombre: string;
    readonly anio: number;
    readonly inicio: string;
    readonly fin: string;
    readonly minutosPorBloque: number;
    readonly minutosDescanso: number;
  };
  readonly cursos: readonly { id: number; nombre: string }[];
  readonly areas: readonly {
    id: number;
    nombre: string;
    horasPorCurso: readonly { cursoId: number; bloquesSemanales: number }[];
  }[];
  readonly turnos: readonly {
    id: number;
    nombre: string;
    inicioMinuto: number | null;
    finMinuto: number | null;
    bloques: readonly {
      id: number;
      periodo: number;
      startMinute: number;
      endMinute: number;
      minutos: number;
    }[];
  }[];
  readonly salones: readonly {
    id: string;
    nombre: string;
    sedeId: number;
    areaId: number;
    turnoId: number;
    capacidad: number;
  }[];
  readonly docentes: readonly {
    id: string;
    nombre: string;
    cursoId: number;
    jobStatus: 'FullTime' | 'PartTime' | 'FreeTime';
    isCoordinator: boolean;
    /** Sin nota: el AG usa el promedio de notas conocidas del mismo curso; sin notas, 0. */
    puntaje_evaluacion: number | null;
    /** null conserva la ausencia de configuración; nunca significa ilimitado. */
    maxBloques: number | null;
    bloquesAsignados: number;
    disponibilidad: readonly TimeInterval[];
  }[];
  /** Incluye bloques libres para no perder la distribución actual de cursos. */
  readonly horarios: readonly (AssignmentBlock & {
    id: number;
    cursoId: number;
    bloqueId: number;
    turnoId: number;
  })[];
}
