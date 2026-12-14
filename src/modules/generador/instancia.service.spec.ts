import { InstanciaService } from './instancia.service';
import type { PrismaService } from '@database/prisma/prisma.service';

const time = (hour: number, minute = 0) =>
  new Date(Date.UTC(1970, 0, 1, hour, minute));
function fixture(schema = 'proceso_prueba_2027') {
  const metadata = {
    id: 1,
    name: schema,
    description: 'Proceso de prueba',
    year: 2027,
    started: new Date('2027-01-01'),
    finished: new Date('2027-04-01'),
    session_minutes: 40,
    break_minutes: 5,
  };
  const docente = {
    id: 'teacher-a',
    courseId: 10,
    maxHours: 18,
    jobStatus: 'FullTime',
    isCoordinator: true,
    puntajeEvaluacion: { toString: () => '17.1250' },
    scheduledHours: 99,
    user: { userProfile: { firstName: 'Ana', lastName: 'Prueba' } },
    availabilities: [
      { weekday: 'Lunes', startMinute: 480, endMinute: 600 },
      { weekday: 'Lunes', startMinute: 600, endMinute: 720 },
    ],
  };
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    $queryRaw: jest.fn().mockResolvedValue([metadata]),
    class: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          {
            id: 'class-a',
            name: 'Aula A',
            idSede: 1,
            areaId: 1,
            shiftId: 1,
            capacity: 100,
          },
        ]),
    },
    area: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          {
            id: 1,
            name: 'Área A',
            areaCourseHours: [{ courseId: 10, totalHours: 6 }],
          },
        ]),
    },
    shift: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 1,
          name: 'T1',
          startTime: time(8),
          endTime: time(12, 40),
          hourSessions: [
            {
              id: 7,
              period: 7,
              startTime: time(12),
              endTime: time(12, 40),
              durationMinutes: 40,
            },
          ],
        },
        {
          id: 2,
          name: 'T2',
          startTime: time(12),
          endTime: time(16, 40),
          hourSessions: [
            {
              id: 8,
              period: 1,
              startTime: time(12),
              endTime: time(12, 40),
              durationMinutes: 40,
            },
          ],
        },
      ]),
    },
    course: {
      findMany: jest.fn().mockResolvedValue([{ id: 10, name: 'Matemática' }]),
    },
    teacher: { findMany: jest.fn().mockResolvedValue([docente]) },
    schedule: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 1,
          classId: 'class-a',
          courseId: 10,
          teacherId: 'teacher-a',
          weekday: 'Lunes',
          hourSessionId: 7,
          hourSession: {
            shiftId: 1,
            startTime: time(12),
            endTime: time(12, 40),
          },
        },
        {
          id: 2,
          classId: 'class-a',
          courseId: 10,
          teacherId: null,
          weekday: 'Martes',
          hourSessionId: 7,
          hourSession: {
            shiftId: 1,
            startTime: time(12),
            endTime: time(12, 40),
          },
        },
      ]),
    },
  };
  const transaction = jest.fn((read: (client: typeof tx) => unknown) =>
    read(tx),
  );
  const getClient = jest.fn(() => ({ $transaction: transaction }));
  const service = new InstanciaService({
    getSchemaName: () => schema,
    getClient,
  } as unknown as PrismaService);
  return { service, tx, transaction, getClient, metadata, docente };
}

describe('InstanciaService: snapshot de solo lectura', () => {
  it('arma relaciones, demanda por área/curso, disponibilidad y carga en memoria', async () => {
    const { service } = fixture();
    const result = await service.cargar();
    expect(result.proceso).toEqual({
      id: 1,
      schema: 'proceso_prueba_2027',
      nombre: 'Proceso de prueba',
      anio: 2027,
      inicio: '2027-01-01',
      fin: '2027-04-01',
      minutosPorBloque: 40,
      minutosDescanso: 5,
    });
    expect(result.salones).toEqual([
      {
        id: 'class-a',
        nombre: 'Aula A',
        sedeId: 1,
        areaId: 1,
        turnoId: 1,
        capacidad: 100,
      },
    ]);
    expect(result.cursos).toEqual([{ id: 10, nombre: 'Matemática' }]);
    expect(result.areas).toEqual([
      {
        id: 1,
        nombre: 'Área A',
        horasPorCurso: [{ cursoId: 10, bloquesSemanales: 6 }],
      },
    ]);
    expect(result.docentes).toEqual([
      {
        id: 'teacher-a',
        nombre: 'Ana Prueba',
        cursoId: 10,
        maxBloques: 18,
        jobStatus: 'FullTime',
        isCoordinator: true,
        puntaje_evaluacion: 17.125,
        bloquesAsignados: 1,
        disponibilidad: [
          { weekday: 'Lunes', startMinute: 480, endMinute: 720 },
        ],
      },
    ]);
    expect(result.horarios).toHaveLength(2);
    expect(result.horarios[1].teacherId).toBeNull();
  });

  it('conserva IDs distintos para bloques compartidos pero los mismos minutos reales', async () => {
    const { service } = fixture();
    const result = await service.cargar('proceso_prueba_2027');
    const first = result.turnos[0].bloques[0],
      second = result.turnos[1].bloques[0];
    expect(first.id).not.toBe(second.id);
    expect([first.periodo, second.periodo]).toEqual([7, 1]);
    expect([first.startMinute, first.endMinute]).toEqual([
      second.startMinute,
      second.endMinute,
    ]);
    expect(result.horarios[0]).toMatchObject({
      classId: 'class-a',
      cursoId: 10,
      teacherId: 'teacher-a',
      turnoId: 1,
      weekday: 'Lunes',
      startMinute: 720,
      endMinute: 760,
    });
  });

  it('usa una sola transacción consistente y obliga a solo lectura antes de consultar', async () => {
    const { service, tx, transaction } = fixture();
    await service.cargar();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
      maxWait: 5000,
      timeout: 30000,
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledWith([
      'SET TRANSACTION READ ONLY',
    ]);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$queryRaw.mock.invocationCallOrder[0],
    );
    for (const model of [
      tx.class,
      tx.area,
      tx.shift,
      tx.course,
      tx.teacher,
      tx.schedule,
    ])
      expect(model.findMany).toHaveBeenCalledTimes(1);
    expect(tx.teacher.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user: { isActive: true } } }),
    );
  });

  it('rechaza procesos distintos al autorizado antes de consultar la BD', async () => {
    const { service, getClient } = fixture();
    await expect(service.cargar('otro_proceso_2027')).rejects.toThrow(
      'contexto autorizado',
    );
    expect(getClient).not.toHaveBeenCalled();
  });

  it('no interpreta core_schema como un proceso académico', async () => {
    const { service, getClient } = fixture('core_schema');
    await expect(service.cargar()).rejects.toThrow('Selecciona un proceso');
    expect(getClient).not.toHaveBeenCalled();
  });

  it('rechaza un proceso no registrado sin consultar sus entidades', async () => {
    const { service, tx } = fixture();
    tx.$queryRaw.mockResolvedValue([]);
    await expect(service.cargar()).rejects.toThrow('no encontrado');
    expect(tx.class.findMany).not.toHaveBeenCalled();
  });

  it('no inventa disponibilidad ni un máximo ilimitado si faltan datos', async () => {
    const { service, tx, docente } = fixture();
    tx.teacher.findMany.mockResolvedValue([
      {
        ...docente,
        maxHours: null,
        availabilities: [],
        user: { userProfile: null },
      },
    ]);
    const result = await service.cargar();
    expect(result.docentes[0]).toMatchObject({
      nombre: 'teacher-a',
      maxBloques: null,
      disponibilidad: [],
    });
  });

  it('carga un proceso vacío sin crear valores por defecto en BD', async () => {
    const { service, tx } = fixture();
    for (const model of [
      tx.class,
      tx.area,
      tx.shift,
      tx.course,
      tx.teacher,
      tx.schedule,
    ])
      model.findMany.mockResolvedValue([]);
    const result = await service.cargar();
    expect([
      result.salones,
      result.areas,
      result.turnos,
      result.cursos,
      result.docentes,
      result.horarios,
    ]).toEqual([[], [], [], [], [], []]);
  });

  it('no retorna una instancia parcial ni usa caché si falla una consulta', async () => {
    const { service, tx } = fixture();
    tx.schedule.findMany.mockRejectedValueOnce(new Error('lectura fallida'));
    await expect(service.cargar()).rejects.toThrow('lectura fallida');
    await expect(service.cargar()).resolves.toHaveProperty('horarios');
  });

  it('devuelve objetos nuevos sin modificar las filas ni la disponibilidad de origen', async () => {
    const { service, docente } = fixture();
    const before = JSON.stringify(docente);
    const first = await service.cargar(),
      second = await service.cargar();
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.docentes[0].disponibilidad).not.toBe(
      second.docentes[0].disponibilidad,
    );
    expect(JSON.stringify(docente)).toBe(before);
  });
});
