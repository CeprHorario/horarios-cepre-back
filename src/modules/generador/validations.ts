import { covers, overlaps, type TimeInterval } from './intervals';

/**
 * Sin dependencias de Prisma, Nest ni BD. Turno, período e ID del bloque no
 * determinan su tiempo: T1/7 y T2/1 (también T2/7 y T3/1) se cruzan cuando
 * comparten día y rango real. Esto conserva los horarios configurables.
 */
export interface AssignmentBlock extends TimeInterval {
  readonly classId: string;
  readonly teacherId?: string | null;
}

export function isAvailable(
  availability: readonly TimeInterval[],
  requested: readonly TimeInterval[],
): boolean {
  return requested.every((interval) => covers(availability, interval));
}

/** Incluye cruces dentro del lote propuesto, no solo con las asignaciones previas. */
export function hasTeacherConflict(
  requested: readonly AssignmentBlock[],
  existing: readonly AssignmentBlock[],
): boolean {
  return hasResourceConflict(requested, existing, (block) => block.teacherId);
}

export function hasClassroomConflict(
  requested: readonly AssignmentBlock[],
  existing: readonly AssignmentBlock[],
): boolean {
  return hasResourceConflict(requested, existing, (block) => block.classId);
}

function hasResourceConflict(
  requested: readonly AssignmentBlock[],
  existing: readonly AssignmentBlock[],
  resource: (block: AssignmentBlock) => string | null | undefined,
): boolean {
  return requested.some((block, index) => {
    const id = resource(block);
    if (!id) return false;
    const conflicts = (other: AssignmentBlock) =>
      resource(other) === id && overlaps(block, other);
    return (
      existing.some(conflicts) || requested.slice(0, index).some(conflicts)
    );
  });
}

/** La carga se mide en bloques pedagógicos, igual que scheduledHours/maxHours. */
export function exceedsMaxLoad(
  scheduledBlocks: number,
  additionalBlocks: number,
  maxBlocks: number | null,
): boolean {
  return (
    maxBlocks === null ||
    ![scheduledBlocks, additionalBlocks, maxBlocks].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    scheduledBlocks + additionalBlocks > maxBlocks
  );
}
