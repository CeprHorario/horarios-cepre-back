import type { TimeInterval } from '../generador';

// Compatibilidad para los consumidores existentes de las reglas puras.
export {
  covers,
  normalizeIntervals,
  overlaps,
  type TimeInterval,
} from '../generador';

// Adaptador de las horas PostgreSQL/Prisma a minutos del dominio.
export function scheduleInterval(schedule: {
  weekday: string;
  hourSession: { startTime: Date; endTime: Date };
}): TimeInterval {
  const minute = (date: Date) => date.getUTCHours() * 60 + date.getUTCMinutes();
  return {
    weekday: schedule.weekday,
    startMinute: minute(schedule.hourSession.startTime),
    endMinute: minute(schedule.hourSession.endTime),
  };
}
