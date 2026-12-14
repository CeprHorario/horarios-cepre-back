import { ScheduleService } from './schedules.service';
import type { PrismaService } from '@database/prisma/prisma.service';

const time = (minute: number) =>
  new Date(Date.UTC(1970, 0, 1, Math.floor(minute / 60), minute % 60));
const schedule = (
  id: number,
  start: number,
  classId = 'a',
  teacherId: string | null = null,
) => ({
  id,
  classId,
  courseId: 1,
  teacherId,
  weekday: 'Lunes',
  hourSessionId: id,
  hourSession: { startTime: time(start), endTime: time(start + 40) },
});

function fixture() {
  const teacher = {
    id: 'teacher',
    user: { isActive: true },
    courseId: 1,
    scheduledHours: 0,
    maxHours: 2,
    schedules: [] as ReturnType<typeof schedule>[],
    availabilities: [{ weekday: 'Lunes', startMinute: 0, endMinute: 1440 }],
  };
  const requested = [schedule(1, 480), schedule(2, 540, 'b')];
  const tx = {
    class: { findUnique: jest.fn().mockResolvedValue({ id: 'a' }) },
    course: { findUnique: jest.fn().mockResolvedValue({ id: 1 }) },
    teacher: {
      findUnique: jest.fn().mockResolvedValue(teacher),
      update: jest.fn(),
    },
    schedule: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest
        .fn()
        .mockResolvedValueOnce(requested)
        .mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
  };
  const service = new ScheduleService({
    getClient: () => ({
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    }),
  } as unknown as PrismaService);
  return { service, tx, teacher, requested };
}

describe('ScheduleService reutiliza las reglas del generador', () => {
  function replacementFixture() {
    const result = fixture();
    result.tx.teacher.findUnique
      .mockReset()
      .mockResolvedValueOnce({ id: 'previous', scheduledHours: 1 })
      .mockResolvedValueOnce(result.teacher);
    result.tx.schedule.findMany
      .mockReset()
      .mockResolvedValueOnce([schedule(1, 480, 'a', 'previous')])
      .mockResolvedValue([]);
    result.tx.schedule.updateMany.mockResolvedValue({ count: 1 });
    return result;
  }

  it('reutiliza las reglas al sustituir y ajusta ambas cargas', async () => {
    const { service, tx } = replacementFixture();
    await expect(
      service.replaceTeacher({
        classId: 'a',
        courseId: 1,
        expectedTeacherId: 'previous',
        teacherId: 'teacher',
      }),
    ).resolves.toMatchObject({ updatedSchedules: 1 });
    expect(tx.teacher.update).toHaveBeenCalledWith({
      where: { id: 'previous' },
      data: { scheduledHours: { decrement: 1 } },
    });
    expect(tx.teacher.update).toHaveBeenCalledWith({
      where: { id: 'teacher' },
      data: { scheduledHours: { increment: 1 } },
    });
  });

  it('rechaza un cruce de salón también al sustituir, sin escribir', async () => {
    const { service, tx } = replacementFixture();
    tx.schedule.findMany
      .mockReset()
      .mockResolvedValueOnce([schedule(1, 480, 'a', 'previous')])
      .mockResolvedValue([schedule(99, 500)]);
    await expect(
      service.replaceTeacher({
        classId: 'a',
        courseId: 1,
        expectedTeacherId: 'previous',
        teacherId: 'teacher',
      }),
    ).rejects.toThrow('otro bloque del salón');
    expect(tx.schedule.updateMany).not.toHaveBeenCalled();
    expect(tx.teacher.update).not.toHaveBeenCalled();
  });

  it('asigna un lote válido y excluye sus propios bloques al revisar el salón', async () => {
    const { service, tx } = fixture();
    await expect(
      service.assignTeacherToSchedules(['a', 'b'], 'teacher'),
    ).resolves.toEqual({ count: 2 });
    expect(tx.schedule.findMany).toHaveBeenNthCalledWith(2, {
      where: {
        classId: { in: ['a', 'b'] },
        weekday: { in: ['Lunes'] },
        id: { notIn: [1, 2] },
      },
      include: { hourSession: true },
    });
    expect(tx.teacher.update).toHaveBeenCalledWith({
      where: { id: 'teacher' },
      data: { scheduledHours: { increment: 2 } },
    });
  });

  it('rechaza la falta de disponibilidad antes de escribir', async () => {
    const { service, tx, teacher } = fixture();
    teacher.availabilities = [];
    await expect(
      service.assignTeacherToSchedules(['a', 'b'], 'teacher'),
    ).rejects.toThrow('disponibilidad');
    expect(tx.schedule.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza el cruce docente con otro ID de bloque y otro salón', async () => {
    const { service, tx, teacher } = fixture();
    teacher.schedules = [schedule(99, 480, 'c', 'teacher')];
    await expect(
      service.assignTeacherToSchedules(['a', 'b'], 'teacher'),
    ).rejects.toThrow('otra clase del docente');
    expect(tx.schedule.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza el cruce de salón con otro curso incluso sin docente asignado', async () => {
    const { service, tx } = fixture();
    tx.schedule.findMany
      .mockReset()
      .mockResolvedValueOnce([schedule(1, 480)])
      .mockResolvedValue([{ ...schedule(99, 500), courseId: 2 }]);
    await expect(
      service.assignTeacherToSchedules(['a'], 'teacher'),
    ).rejects.toThrow('otro bloque del salón');
    expect(tx.schedule.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza exceder la carga máxima del lote, sin actualizar cargas', async () => {
    const { service, tx, teacher } = fixture();
    teacher.maxHours = 1;
    await expect(
      service.assignTeacherToSchedules(['a', 'b'], 'teacher'),
    ).rejects.toThrow('suficiente capacidad');
    expect(tx.schedule.updateMany).not.toHaveBeenCalled();
    expect(tx.teacher.update).not.toHaveBeenCalled();
  });

  it('detecta cruces del mismo docente dentro del propio lote', async () => {
    const { service, tx } = fixture();
    tx.schedule.findMany
      .mockReset()
      .mockResolvedValueOnce([schedule(1, 480), schedule(2, 480, 'b')]);
    await expect(
      service.assignTeacherToSchedules(['a', 'b'], 'teacher'),
    ).rejects.toThrow('otra clase del docente');
    expect(tx.schedule.updateMany).not.toHaveBeenCalled();
  });
});
