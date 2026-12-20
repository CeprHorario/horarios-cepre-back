import { BadRequestException } from '@nestjs/common';
import type { ClassSessionRecord } from '../../generated/prisma/client';
import type { SessionTx } from '../class-session-records/session.types';
import {
  assertPartTeacherAvailable,
  teacherAvailabilityConditions,
  teacherAvailabilitySql,
} from './teacher-availability';

const block = {
  start: '2026-12-20T22:30:00.000Z',
  end: '2026-12-20T23:10:00.000Z',
  startMinute: 1050,
  endMinute: 1090,
};

describe('Disponibilidad docente: SQL compuesto', () => {
  it('combina las seis condiciones con la misma lógica que el diagnóstico', () => {
    const sql = teacherAvailabilitySql('2026-12-25', [block], 7, [3]);
    for (const piece of [
      'person.course_id=',
      'FROM schedules s',
      'FROM teacher_availabilities a',
      'FROM session_coverages c',
      'r.effective_teacher_id=person.id',
      'FROM replacement_requests req',
    ])
      expect(sql.sql).toContain(piece);
    expect(sql.sql.trimStart().startsWith('AND ')).toBe(true);
  });

  it('en jornada adelantada exige la disponibilidad del día académico (viernes), no del domingo', () => {
    const c = teacherAvailabilityConditions(
      '2026-12-20',
      [block],
      7,
      [3],
      '2026-12-25',
    );
    expect(c.covered.values).toContain('FRIDAY');
    expect(c.covered.sql).not.toContain('session_week_plans');
    // Cruces: horario del domingo y del día académico que se dicta ese domingo.
    expect(c.busySchedule.values).toEqual(
      expect.arrayContaining(['SUNDAY', 'FRIDAY']),
    );
  });
});

describe('assertPartTeacherAvailable', () => {
  const record = {
    id: 3,
    courseId: 7,
    date: new Date('2026-12-20T00:00:00Z'),
    academicDate: new Date('2026-12-25T00:00:00Z'),
    scheduledStart: new Date(block.start),
    scheduledEnd: new Date(block.end),
  } as ClassSessionRecord;
  const tx = (responses: unknown[][]) => {
    const queue = [...responses];
    return {
      $queryRaw: jest.fn(() => Promise.resolve(queue.shift() ?? [])),
    } as unknown as SessionTx & { $queryRaw: jest.Mock };
  };

  it('no lanza si el docente es elegible y no ejecuta el diagnóstico', async () => {
    const t = tx([[], [{ id: 't1' }]]);
    await expect(
      assertPartTeacherAvailable(
        t,
        record,
        '00000000-0000-0000-0000-000000000001',
      ),
    ).resolves.toBeUndefined();
    expect(t.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('si no es elegible explica la causa con el día académico de la jornada adelantada', async () => {
    const t = tx([
      [],
      [],
      [
        {
          active: true,
          role: 'profesor',
          teacherCourse: 'Química',
          recordCourse: 'Química',
          sameCourse: true,
          covered: false,
          ranges: null,
          busySchedule: false,
          conflictClasses: null,
          busyCoverage: false,
          busyPart: false,
          busyRequest: false,
        },
      ],
    ]);
    const attempt = assertPartTeacherAvailable(
      t,
      record,
      '00000000-0000-0000-0000-000000000001',
    );
    await expect(attempt).rejects.toThrow(BadRequestException);
    await expect(
      assertPartTeacherAvailable(
        tx([
          [],
          [],
          [
            {
              active: true,
              role: 'profesor',
              teacherCourse: 'Química',
              recordCourse: 'Química',
              sameCourse: true,
              covered: false,
              ranges: null,
              busySchedule: false,
              conflictClasses: null,
              busyCoverage: false,
              busyPart: false,
              busyRequest: false,
            },
          ],
        ]),
        record,
        '00000000-0000-0000-0000-000000000001',
      ),
    ).rejects.toThrow(
      'No se puede asignar: no registró disponibilidad el viernes (día académico de esta jornada adelantada)',
    );
  });

  it('correo sin docente en el proceso', async () => {
    await expect(
      assertPartTeacherAvailable(
        tx([[], [], []]),
        record,
        '00000000-0000-0000-0000-000000000001',
      ),
    ).rejects.toThrow('no corresponde a un docente registrado');
  });
});
