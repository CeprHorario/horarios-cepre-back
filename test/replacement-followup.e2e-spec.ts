import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/database/prisma/prisma.service';
import { SchemaManagerService } from '../src/database/schema-manager/schema-manger.service';
import { ClassSessionRecordsService } from '../src/modules/class-session-records/class-session-records.service';
import { SessionJournalService } from '../src/modules/class-session-records/session-journal.service';
import type { SessionPrincipal } from '../src/modules/class-session-records/session.types';
import { OperationsService } from '../src/modules/operations/operations.service';
import { OperationsContext } from '../src/modules/operations/operations-context.service';
import { RequestDocuments } from '../src/modules/operations/request-document.service';
import { installPartTestClock } from './helpers/part-test-clock';
import { SessionFilesFixture } from './helpers/session-files-fixtures';

const TITULAR_DNI = '92000001',
  REPLACEMENT_DNI = '92000002',
  DAY = '2026-11-03';
interface Row {
  coverageId: number;
  recordId: number;
  version: number;
  status: string;
  started: boolean;
  titular: string;
  replacement: string;
}

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
suite(
  'Reemplazos registrados en el parte: aprobación, documento e incidencia',
  () => {
    const f = new SessionFilesFixture();
    const schemas = {
      assertAvailable: () => Promise.resolve(),
    } as unknown as SchemaManagerService;
    const prisma = f.apiPrisma as unknown as PrismaService;
    const records = new ClassSessionRecordsService(prisma, f.context, schemas),
      journal = new SessionJournalService(records),
      operations = new OperationsService(
        new OperationsContext(prisma, f.context, schemas),
        records,
        {} as RequestDocuments,
      );
    let titularId: string,
      replacementId: string,
      period = 1;
    const db = () => f.client();
    const as = <T>(name: string, work: (p: SessionPrincipal) => Promise<T>) =>
      f.context.run(
        {
          schema: f.schema,
          routing: { adminSchema: f.schema, userSchema: f.schema },
        },
        () => work(f.principals[name]),
      );
    /** Cada caso usa su salón: la incidencia es una por titular, salón y jornada. */
    const room = async () =>
      (
        await db().class.create({
          data: {
            name: `Salón ${randomUUID().slice(0, 8)}`,
            idSede: 1,
            areaId: 1,
            shiftId: 1,
          },
        })
      ).id;
    const part = async (
      classId: string,
      titular: string | null = titularId,
    ) => {
      period++;
      const minute = 480 + period * 10,
        at = (m: number) =>
          `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const hour = await db().hourSession.create({
        data: {
          id: period,
          period,
          shiftId: 1,
          startTime: new Date(`1970-01-01T${at(minute)}:00Z`),
          endTime: new Date(`1970-01-01T${at(minute + 10)}:00Z`),
        },
      });
      return db().classSessionRecord.create({
        data: {
          date: new Date(DAY),
          classId,
          hourSessionId: hour.id,
          shiftId: 1,
          areaId: 1,
          courseId: 1,
          period,
          pedagogicalMinutes: 40,
          scheduledStart: new Date(`${DAY}T${at(minute)}:00-05:00`),
          scheduledEnd: new Date(`${DAY}T${at(minute + 10)}:00-05:00`),
          shiftEnd: new Date(`${DAY}T20:00:00-05:00`),
          editDeadline: new Date(`${DAY}T21:30:00-05:00`),
          titularTeacherId: titular,
          monitorAccountId: f.principals.monitor.userId,
          supervisorId: f.supervisorId,
          snapshot: { className: 'Aula sintética', course: 'Curso sintético' },
          timingPolicy: {},
        },
      });
    };
    const propose = (r: { id: number; version: number }) =>
      as('monitor', (p) =>
        records.update(p, r.id, {
          expectedVersion: r.version,
          classState: 'RN',
          replacementEmail: 'reemplazo-followup@test.invalid',
          operationId: randomUUID(),
        }),
      );
    const emergency = (targets: { id: number; version: number }[]) =>
      as('supervisor', (p) =>
        journal.cover(p, {
          targets: targets.map((r) => ({
            recordId: r.id,
            expectedVersion: r.version,
          })),
          kind: 'TEACHER',
          personId: replacementId,
          mode: 'EMERGENCY',
          reason: 'El titular no se presentó',
        }),
      );
    const review = async () =>
      (await as('admin', (p) =>
        operations.coverageReview(p, { page: 1, limit: 100 }),
      )) as { data: Row[]; total: number; pending: number };
    const resolve = (row: Row, status: string) =>
      as('admin', (p) =>
        journal.resolve(p, row.coverageId, {
          expectedVersion: row.version,
          status,
          reason: 'Decisión administrativa de prueba',
        }),
      );
    const notices = async (userId: string) =>
      (
        await f.pg.query<{ kind: string; title: string; message: string }>(
          'SELECT kind,title,message FROM public.operation_notifications WHERE process_schema=$1 AND recipient_id=$2 ORDER BY created_at,id',
          [f.schema, userId],
        )
      ).rows;
    const incidences = async (classId: string, dni = TITULAR_DNI) =>
      (
        await f.pg.query<{
          id: string;
          title: string;
          description: string;
          status: string;
          actions: string[];
        }>(
          `SELECT i.id,i.title,i.description,i.status,(SELECT array_agg(e.action::text ORDER BY e.id) FROM public.person_incidence_events e WHERE e.incidence_id=i.id) actions
         FROM public.person_incidences i WHERE i.process_schema=$1 AND i.class_id=$2 AND i.subject_dni=$3 ORDER BY i.created_at`,
          [f.schema, classId, dni],
        )
      ).rows;
    /** Aviso previo del titular por el sistema, todavía en revisión. */
    const request = (r: {
      classId: string;
      hourSessionId: number;
      scheduledStart: Date;
      scheduledEnd: Date;
    }) =>
      f.pg.query(
        `INSERT INTO "${f.schema}".replacement_requests(requester_user_id,requester_role,subject_user_id,subject_role,kind,replacement_user_id,class_id,course_id,date,starts_at,ends_at,blocks,reason,pdf_object,pdf_generation,pdf_sha256,pdf_size,evidence_count,operation_id)
       SELECT $1,'profesor',$1,'profesor','NORMAL',t.user_id,$2,1,$3,$4,$5,$6::jsonb,'Aviso previo','x','1','x',1,0,$7 FROM "${f.schema}".teachers t WHERE t.id=$8`,
        [
          f.principals.teacher.userId,
          r.classId,
          DAY,
          r.scheduledStart,
          r.scheduledEnd,
          JSON.stringify([
            {
              classId: r.classId,
              hourSessionId: r.hourSessionId,
              start: r.scheduledStart,
              end: r.scheduledEnd,
            },
          ]),
          randomUUID(),
          replacementId,
        ],
      );

    beforeAll(async () => {
      await f.initialize();
      await db().userProfile.create({
        data: {
          userId: f.principals.teacher.userId,
          firstName: 'Docente',
          lastName: 'Titular',
          dni: TITULAR_DNI,
        },
      });
      titularId = (
        await db().teacher.create({
          data: {
            userId: f.principals.teacher.userId,
            courseId: 1,
            jobStatus: 'PartTime',
          },
        })
      ).id;
      const user = await db().user.create({
        data: {
          email: 'reemplazo-followup@test.invalid',
          role: 'profesor',
          userProfile: {
            create: {
              firstName: 'Docente',
              lastName: 'Reemplazante',
              dni: REPLACEMENT_DNI,
            },
          },
        },
      });
      replacementId = (
        await db().teacher.create({
          data: { userId: user.id, courseId: 1, jobStatus: 'PartTime' },
        })
      ).id;
      await db().teacherAvailability.create({
        data: {
          teacherId: replacementId,
          weekday: 'Martes',
          startMinute: 0,
          endMinute: 1440,
        },
      });
      const clock = await installPartTestClock(db(), f.schema);
      await clock.set(new Date(`${DAY}T19:00:00-05:00`), 0);
    }, 60000);
    afterAll(async () => {
      await f.pg.query(
        'DELETE FROM public.operation_notifications WHERE process_schema=$1',
        [f.schema],
      );
      await f.close();
    });

    it('RN sin solicitud: avisa al admin que apruebe y, aprobado, el documento sigue pendiente del titular', async () => {
      const classId = await room(),
        record = await part(classId);
      await propose(record);
      const admin = await notices(f.principals.admin.userId);
      expect(admin).toHaveLength(1);
      expect(admin[0]).toMatchObject({
        kind: 'part.replacement.proposed',
        title: 'Reemplazo sin solicitud en el sistema: requiere tu aprobación',
      });
      expect(admin[0].message).toContain('Solicitudes');
      expect((await notices(f.principals.supervisor.userId))[0].title).toBe(
        'Propuesta de reemplazo pendiente',
      );
      expect(
        (await notices(f.principals.teacher.userId)).map((n) => n.title),
      ).toEqual(['Te registraron un reemplazo: adjunta tu documento']);

      let row = (await review()).data.find((r) => r.recordId === record.id)!;
      expect(row).toMatchObject({
        status: 'PENDING',
        started: false,
        titular: 'Docente Titular',
        replacement: 'Docente Reemplazante',
      });
      await expect(
        as('supervisor', (p) =>
          operations.coverageReview(p, { page: 1, limit: 20 }),
        ),
      ).rejects.toMatchObject({ status: 403 });

      await resolve(row, 'AUTHORIZED');
      expect(
        await db().classSessionRecord.findUniqueOrThrow({
          where: { id: record.id },
        }),
      ).toMatchObject({ classState: 'RN', effectiveTeacherId: replacementId });
      row = (await review()).data.find((r) => r.recordId === record.id)!;
      expect(row.status).toBe('AUTHORIZED');
      const pending = (await as('teacher', (p) =>
        operations.pendingDocuments(p),
      )) as { classId: string }[];
      expect(pending.some((p) => p.classId === classId)).toBe(true);
      expect(
        (await notices(f.principals.teacher.userId)).map((n) => n.title),
      ).toContain('Reemplazo aprobado: falta adjuntar tu documento');
      // Avisó con antelación por otro medio: no es una inasistencia.
      expect(await incidences(classId)).toHaveLength(0);
    });

    it('rechazar un RN lo retira del parte y permite proponer otro; con horas registradas conserva los hechos', async () => {
      const classId = await room(),
        record = await part(classId);
      await propose(record);
      await resolve(
        (await review()).data.find((r) => r.recordId === record.id)!,
        'REJECTED',
      );
      const clean = await db().classSessionRecord.findUniqueOrThrow({
        where: { id: record.id },
      });
      expect(clean).toMatchObject({
        classState: null,
        effectiveTeacherId: null,
      });
      expect((await review()).data.some((r) => r.recordId === record.id)).toBe(
        false,
      );
      const again = await propose(clean);
      expect(again.classState).toBe('RN');
      const started = await as('monitor', (p) =>
        records.update(p, record.id, {
          expectedVersion: again.version,
          actualStart: record.scheduledStart.toISOString(),
        }),
      );
      const row = (await review()).data.find((r) => r.recordId === record.id)!;
      expect(row).toMatchObject({ started: true, version: started.version });
      await resolve(row, 'REJECTED');
      expect(
        await db().classSessionRecord.findUniqueOrThrow({
          where: { id: record.id },
        }),
      ).toMatchObject({
        classState: 'RN',
        effectiveTeacherId: replacementId,
        actualStart: record.scheduledStart,
      });
    });

    it('RN con solicitud en trámite: el aviso no dice que falta la solicitud', async () => {
      const record = await part(await room());
      await request(record);
      await propose(record);
      expect((await notices(f.principals.admin.userId)).at(-1)!.title).toBe(
        'Reemplazo por aprobar: el titular tiene una solicitud en trámite',
      );
    });

    it('RE abre una sola incidencia al titular por jornada, avisa al admin y deja el documento pendiente', async () => {
      const classId = await room(),
        first = await part(classId),
        second = await part(classId),
        third = await part(classId);
      await emergency([first, second]);
      let rows = await incidences(classId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        title: 'Inasistencia sin aviso: reemplazo de emergencia',
        status: 'OPEN',
        actions: ['CREATED'],
      });
      expect(rows[0].description).toContain('Docente Reemplazante');
      expect(rows[0].description).toContain(
        `${first.period}º y ${second.period}º bloque`,
      );
      expect(await incidences(classId, REPLACEMENT_DNI)).toHaveLength(0);
      const notice = (await notices(f.principals.admin.userId)).at(-1)!;
      expect(notice.kind).toBe('part.emergency.registered');
      expect(notice.message).toContain('Se abrió una incidencia al titular');
      expect((await notices(f.principals.teacher.userId)).at(-1)!.title).toBe(
        'Reemplazo aprobado: falta adjuntar tu documento',
      );

      await emergency([third]);
      rows = await incidences(classId);
      expect(rows).toHaveLength(1);
      expect(rows[0].actions).toEqual(['CREATED', 'EMERGENCY_ADDED']);

      const row = (await review()).data.find((r) => r.recordId === third.id)!;
      await resolve(row, 'REVOKED');
      expect((await incidences(classId))[0]).toMatchObject({
        status: 'OPEN',
        actions: ['CREATED', 'EMERGENCY_ADDED', 'EMERGENCY_REVOKED'],
      });
    });

    it('RE sin incidencia: el titular ya había avisado, no tiene DNI o el bloque no tiene titular', async () => {
      const requested = await part(await room());
      await request(requested);
      await emergency([requested]);
      expect(await incidences(requested.classId)).toHaveLength(0);
      expect(
        (await notices(f.principals.admin.userId)).at(-1)!.message,
      ).toContain('ya tenía una solicitud');

      const user = await db().user.create({
        data: { email: 'sin-dni@test.invalid', role: 'profesor' },
      });
      const other = await db().teacher.create({
        data: { userId: user.id, courseId: 1, jobStatus: 'PartTime' },
      });
      await emergency([await part(await room(), other.id)]);
      expect(
        (await notices(f.principals.admin.userId)).at(-1)!.message,
      ).toContain('no tiene un DNI válido');

      await emergency([await part(await room(), null)]);
      expect(
        (await notices(f.principals.admin.userId)).at(-1)!.message,
      ).toContain('no tiene docente titular');
    });

    it('rechazar RN cierra el pendiente y avisa a titular y reemplazante sin el motivo', async () => {
      const record = await part(await room());
      await propose(record);
      const row = (await review()).data.find(r => r.recordId === record.id)!;
      const cv = await db().sessionCoverage.findUniqueOrThrow({ where: { id: row.coverageId } });
      const teacher = await db().teacher.findUniqueOrThrow({ where: { id: replacementId } });
      const event = async (key: string) => (await f.pg.query<{recipient_id:string;title:string;message:string;resolved_at:Date|null}>(
        'SELECT recipient_id,title,message,resolved_at FROM public.operation_notifications WHERE process_schema=$1 AND dedupe_key=$2',
        [f.schema, `${f.schema}:${key}`],
      )).rows;
      expect(await event(`replacement-teacher:${cv.operationId}:PROPOSED`)).toMatchObject([{recipient_id:teacher.userId}]);
      await resolve(row, 'REJECTED');
      await expect(resolve(row, 'REJECTED')).rejects.toMatchObject({status:409});
      expect((await event(`coverage-document:${cv.operationId}:PENDING`))[0]?.resolved_at).toBeInstanceOf(Date);
      const titularNotice = await event(`replacement-titular:coverage:${cv.id}:REJECTED`);
      expect(titularNotice).toMatchObject([{recipient_id:f.principals.teacher.userId,message:'Ya no necesitas adjuntar documento para este reemplazo.'}]);
      const teacherNotice = await event(`replacement-teacher:coverage:${cv.id}:REJECTED`);
      expect(teacherNotice).toMatchObject([{recipient_id:teacher.userId,title:'Reemplazo rechazado'}]);
      expect(JSON.stringify([titularNotice,teacherNotice])).not.toContain('Decisión administrativa de prueba');
    });

    it('avisa al monitor una vez por RE y conserva el pendiente mientras otro bloque siga autorizado', async () => {
      const classId = await room();
      const {operationId,data} = await emergency([await part(classId), await part(classId)]);
      const all = async (pattern: string) => (await f.pg.query<{recipient_id:string;resolved_at:Date|null}>(
        'SELECT recipient_id,resolved_at FROM public.operation_notifications WHERE process_schema=$1 AND dedupe_key LIKE $2',
        [f.schema,`${f.schema}:${pattern}`],
      )).rows;
      const monitorNotices = await all(`part-emergency:${operationId}:%`);
      expect(monitorNotices.filter(n => n.recipient_id === f.principals.monitor.userId)).toHaveLength(1);
      expect(monitorNotices.filter(n => n.recipient_id === f.principals.supervisor.userId)).toHaveLength(0);
      for(const [i,cv] of data.entries()){
        const row = (await review()).data.find(r => r.coverageId === cv.id)!;
        await resolve(row,'REVOKED');
        const [pending] = await all(`coverage-document:${operationId}:AUTHORIZED`);
        if(i===0) expect(pending.resolved_at).toBeNull();
        else expect(pending.resolved_at).toBeInstanceOf(Date);
        await expect(resolve(row,'REVOKED')).rejects.toMatchObject({status:409});
        expect(await all(`replacement-teacher:coverage:${cv.id}:REVOKED`)).toHaveLength(1);
      }
    });

    it('un RE del mismo curso con dos titulares envía un solo aviso completo al monitor', async () => {
      const classId = await room();
      const user = await db().user.create({data:{email:'segunda-titular@test.invalid',role:'profesor'}});
      const other = await db().teacher.create({data:{userId:user.id,courseId:1,jobStatus:'FullTime'}});
      const first = await part(classId), second = await part(classId,other.id);
      const {operationId} = await emergency([first,second]);
      const {rows} = await f.pg.query<{message:string}>(`SELECT message FROM public.operation_notifications
        WHERE process_schema=$1 AND recipient_id=$2 AND dedupe_key LIKE $3`,
      [f.schema,f.principals.monitor.userId,`${f.schema}:part-emergency:${operationId}:%`]);
      expect(rows).toHaveLength(1);
      expect(rows[0].message).toContain(`${first.period}º y ${second.period}º bloque`);
      expect(rows[0].message).not.toContain('incidencia');
    });

    it('ofrece solo docentes del curso libres y distingue «sin registrar» de «no disponible»', async () => {
      const classId = await room(),
        first = await part(classId),
        second = await part(classId);
      const minute = (d: Date) =>
        (d.getUTCHours() - 5) * 60 + d.getUTCMinutes();
      const course = await db().course.create({
        data: { id: 90, name: `Otro curso ${randomUUID().slice(0, 8)}` },
      });
      const teacher = async (
        lastName: string,
        availability: [string, number, number][] = [],
        courseId = 1,
      ) => {
        const user = await db().user.create({
          data: {
            email: `cand-${lastName.toLowerCase()}@test.invalid`,
            role: 'profesor',
            userProfile: { create: { firstName: 'Candidato', lastName } },
          },
        });
        const { id } = await db().teacher.create({
          data: { userId: user.id, courseId, jobStatus: 'PartTime' },
        });
        for (const [weekday, startMinute, endMinute] of availability)
          await db().teacherAvailability.create({
            data: {
              teacherId: id,
              weekday: weekday as 'Martes',
              startMinute,
              endMinute,
            },
          });
        return id;
      };
      await teacher('Libre', [['Martes', 0, 1440]]);
      await teacher('Parcial', [
        ['Martes', minute(first.scheduledStart), minute(first.scheduledEnd)],
      ]);
      await teacher('Sinregistro');
      await teacher('Otrodia', [['Miercoles', 0, 1440]]);
      await teacher('Otrocurso', [['Martes', 0, 1440]], course.id);
      // Sin disponibilidad cargada, un cruce de horario sigue descartándolo.
      const busy = await teacher('Ocupado');
      await db().schedule.create({
        data: {
          classId: await room(),
          courseId: 1,
          teacherId: busy,
          hourSessionId: first.hourSessionId,
          weekday: 'Martes',
        },
      });
      const list = async (query: object = {}) =>
        (await as('monitor', (p) =>
          records.people(p, first.id, {
            kind: 'TEACHER',
            search: 'cand-',
            page: 1,
            limit: 25,
            ...query,
          }),
        )) as unknown as {
          data: {
            name: string;
            email: string;
            availability: string;
          }[];
          total: number;
        };
      const names = (r: Awaited<ReturnType<typeof list>>) =>
        r.data.map((p) => [p.name, p.availability]);
      expect(names(await list())).toEqual([
        ['Candidato Libre', 'COVERS'],
        ['Candidato Parcial', 'COVERS'],
        ['Candidato Sinregistro', 'UNREGISTERED'],
      ]);
      // Emergencia en varios bloques: libre en todos, no solo en el primero.
      expect(
        names(await list({ recordIds: `${first.id},${second.id}` })),
      ).toEqual([
        ['Candidato Libre', 'COVERS'],
        ['Candidato Sinregistro', 'UNREGISTERED'],
      ]);
      expect((await list({ search: 'candidato libre' })).total).toBe(1);
      await expect(
        list({ recordIds: `${(await part(await room())).id}` }),
      ).rejects.toMatchObject({ status: 400 });

      const proposeWith = (email: string) =>
        as('monitor', (p) =>
          records.update(p, first.id, {
            expectedVersion: first.version,
            classState: 'RN',
            replacementEmail: email,
            operationId: randomUUID(),
          }),
        );
      await expect(
        proposeWith('cand-otrodia@test.invalid'),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        proposeWith('cand-ocupado@test.invalid'),
      ).rejects.toMatchObject({ status: 400 });
      expect(
        (await proposeWith('cand-sinregistro@test.invalid')).classState,
      ).toBe('RN');
    });

    it('SD abre una incidencia grave al titular, una por jornada, y corregirlo deja constancia', async () => {
      const classId = await room(),
        first = await part(classId),
        second = await part(classId);
      // Una solicitud en trámite no la evita, pero queda anotada.
      await request(first);
      const mark = (r: { id: number; version: number }, classState: string) =>
        as('monitor', (p) =>
          records.update(p, r.id, { expectedVersion: r.version, classState }),
        );
      const absent = await mark(first, 'SD');
      let rows = await incidences(classId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        title: 'Incidencia grave: sin docente, clase no dictada',
        status: 'OPEN',
        actions: ['CREATED'],
      });
      expect(rows[0].description).toContain(
        'solicitud de reemplazo en trámite',
      );
      const graves = async () =>
        (await notices(f.principals.admin.userId)).filter(
          (n) => n.kind === 'part.no-teacher.registered',
        );
      expect(await graves()).toHaveLength(1);
      expect((await graves())[0].message).toContain(
        'No se presentó Docente Titular',
      );

      await mark(second, 'SD');
      expect(await graves()).toHaveLength(1);
      await mark(absent, 'T');
      rows = await incidences(classId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: 'OPEN',
        actions: ['CREATED', 'NO_TEACHER_ADDED', 'NO_TEACHER_CORRECTED'],
      });
    });

    it('SD con reemplazante asignado responde el reemplazante, no el titular', async () => {
      const classId = await room(),
        record = await part(classId),
        covered = await propose(record);
      await as('monitor', (p) =>
        records.update(p, record.id, {
          expectedVersion: covered.version,
          classState: 'SD',
        }),
      );
      expect(await incidences(classId)).toHaveLength(0);
      expect(
        (await incidences(classId, REPLACEMENT_DNI)).map((i) => i.title),
      ).toEqual(['Incidencia grave: el reemplazante no se presentó']);
    });

    it('un RE sobre un bloque marcado SD corrige la incidencia grave', async () => {
      const classId = await room(),
        record = await part(classId),
        absent = await as('monitor', (p) =>
          records.update(p, record.id, {
            expectedVersion: record.version,
            classState: 'SD',
          }),
        );
      await emergency([absent]);
      expect(
        (await incidences(classId)).find((i) => i.title.includes('grave'))!
          .actions,
      ).toEqual(['CREATED', 'NO_TEACHER_CORRECTED']);
    });

    it('las observaciones del titular y del reemplazante van al historial de cada uno', async () => {
      const classId = await room(),
        record = await part(classId);
      await emergency([record]);
      const covered = await db().classSessionRecord.findUniqueOrThrow({
        where: { id: record.id },
      });
      const titular = {
          id: randomUUID(),
          target: 'TITULAR' as const,
          description: 'No respondió las llamadas',
        },
        replacement = {
          id: randomUUID(),
          target: 'TEACHER' as const,
          description: 'Llegó sin material',
        };
      const saved = await as('monitor', (p) =>
        records.update(p, record.id, {
          expectedVersion: covered.version,
          structuredObservations: [titular, replacement],
        }),
      );
      const own = (await incidences(classId)).filter((i) =>
        i.title.startsWith('Observaciones'),
      );
      expect(own.map((i) => i.description)).toEqual([
        'No respondió las llamadas',
      ]);
      expect(
        (await incidences(classId, REPLACEMENT_DNI)).map((i) => i.description),
      ).toEqual(['Llegó sin material']);
      // Quitar solo la del titular no toca el historial del reemplazante.
      await as('monitor', (p) =>
        records.update(p, record.id, {
          expectedVersion: saved.version,
          structuredObservations: [replacement],
        }),
      );
      expect(
        (await incidences(classId)).find((i) => i.id === own[0].id)!.actions,
      ).toEqual(['CREATED', 'OBSERVATIONS_CLEARED']);
      expect((await incidences(classId, REPLACEMENT_DNI))[0].actions).toEqual([
        'CREATED',
      ]);
    });
  },
);
