import { BadRequestException, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import { SessionFilesFixture } from './helpers/session-files-fixtures';
import { PrismaService } from '../src/database/prisma/prisma.service';
import { RequestContext } from '../src/database/schema-manager/request-context';
import { SchemaManagerService } from '../src/database/schema-manager/schema-manger.service';
import { SchemaManagerInterceptor } from '../src/database/schema-manager/schema-manager.interceptor';
import { JwtStrategy } from '../src/modules/auth/strategies/jwt.strategy';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { AuthorizationGuard } from '../src/modules/auth/guards/authorization.guard';
import { AuthGlobalGuard } from '../src/modules/auth/guards/auth-global.guard';
import { TokenRevocationService } from '../src/modules/auth/token-revocation.service';
import { PermissionsService } from '../src/modules/permissions/permissions.service';
import { RuntimeConfigService } from '../src/modules/runtime-config/runtime-config.service';
import { ClassSessionContextGuard } from '../src/modules/class-session-records/class-session-context.guard';
import { InstanciaService } from '../src/modules/generador/instancia.service';
import { GeneracionesRepository } from '../src/modules/generador/generaciones.repository';
import {
  GeneracionesService,
  GENERATION_WORKER,
} from '../src/modules/generador/generaciones.service';
import { GenerationApprovalService } from '../src/modules/generador/generation-approval.service';
import { GeneracionesController } from '../src/modules/generador/generaciones.controller';
import { generarAG } from '../src/modules/generador/ag.engine';
import type { ejecutarAGEnWorker } from '../src/modules/generador/ag.runner';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
suite('Generaciones HTTP: permisos, persistencia y aprobación aislada', () => {
  jest.setTimeout(120000);
  const fixture = new SessionFilesFixture(),
    secret = 'generaciones-only-test-secret-32-bytes';
  const jwt = new JwtService({ secret });
  let app: INestApplication,
    runs: GeneracionesService,
    repo: GeneracionesRepository,
    instancias: InstanciaService,
    teacherId: string;
  let routing: { adminSchema: string; userSchema: string };
  const defaults = {
    semilla: 12,
    poblacion: 4,
    generacionesEtapa1: 1,
    generacionesEtapa2: 1,
    dias: ['Lunes'],
    respetarAsignaciones: false,
  };
  let worker: typeof ejecutarAGEnWorker = (input, options) =>
    Promise.resolve(generarAG(input, options));
  const workerPort: typeof ejecutarAGEnWorker = (...args) => worker(...args);
  const db = () => fixture.client();
  const api = (method: 'get' | 'post', path = '', role = 'admin') => {
    const principal = fixture.principals[role];
    const token = jwt.sign(
      {
        id: principal.userId,
        email: principal.email,
        role: principal.role,
        schema: role === 'admin' ? 'core_schema' : fixture.schema,
      },
      { issuer: 'cepr', audience: 'cepr-api', expiresIn: '5m' },
    );
    return request(app.getHttpServer() as Server)
      [method]('/generaciones' + path)
      .set('Authorization', 'Bearer ' + token);
  };
  const body = <T>(response: { body: unknown }) => response.body as T;
  const create = async () =>
    body<{ id: string; estado: string }>(
      await api('post').send(defaults).expect(202),
    );
  const completed = async () => {
    const job = await create();
    await runs.procesarPendientes();
    return job;
  };
  const snapshot = () => db().schedule.findMany({ orderBy: { id: 'asc' } });
  beforeAll(async () => {
    await fixture.initialize();
    routing = { adminSchema: fixture.schema, userSchema: fixture.schema };
    await fixture.pg.query(
      "INSERT INTO public.admission_processes(name,year,is_current,started,finished,structure_version) VALUES($1,2027,false,'2027-01-01','2027-04-01','test'),($2,2027,false,'2027-01-01','2027-04-01','test')",
      [fixture.schema, fixture.otherSchema],
    );
    await db().shift.update({
      where: { id: 1 },
      data: {
        startTime: new Date('1970-01-01T08:00Z'),
        endTime: new Date('1970-01-01T09:25Z'),
      },
    });
    await db().hourSession.create({
      data: {
        id: 2,
        shiftId: 1,
        period: 2,
        startTime: new Date('1970-01-01T08:45Z'),
        endTime: new Date('1970-01-01T09:25Z'),
      },
    });
    await db().course.create({ data: { id: 2, name: 'Curso anterior' } });
    await db().areaCourseHour.create({
      data: { areaId: 1, courseId: 1, totalHours: 2 },
    });
    const teacher = await db().teacher.create({
      data: {
        userId: fixture.principals.teacher.userId,
        courseId: 1,
        maxHours: 2,
        jobStatus: 'FreeTime',
      },
    });
    teacherId = teacher.id;
    const apiPrisma = {
      ...fixture.apiPrisma,
      getSchemaName: () => fixture.prisma.getSchemaName(),
    };
    const module = await Test.createTestingModule({
      controllers: [GeneracionesController],
      providers: [
        InstanciaService,
        GeneracionesRepository,
        GeneracionesService,
        GenerationApprovalService,
        ClassSessionContextGuard,
        JwtStrategy,
        JwtAuthGuard,
        AuthorizationGuard,
        AuthGlobalGuard,
        SchemaManagerInterceptor,
        { provide: GENERATION_WORKER, useValue: workerPort },
        { provide: PrismaService, useValue: apiPrisma },
        { provide: RequestContext, useValue: fixture.context },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            JWT_SECRET: secret,
            CORE_SCHEMA: fixture.coreSchema,
          }),
        },
        {
          provide: TokenRevocationService,
          useValue: { assertActive: () => Promise.resolve() },
        },
        {
          provide: RuntimeConfigService,
          useValue: {
            getCurrent: () =>
              Promise.resolve({
                schemaRouting: routing,
                maintenance: { enabled: false },
              }),
          },
        },
        {
          provide: SchemaManagerService,
          useValue: {
            assertAvailable: () => Promise.resolve(),
            getCurrent: () => Promise.resolve({ name: fixture.schema }),
          },
        },
        {
          provide: PermissionsService,
          useValue: { checkPermission: () => Promise.resolve(true) },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      if ('x-schema' in req.headers)
        return next(new BadRequestException('Selección de esquema prohibida'));
      fixture.context.run({}, next);
    });
    app.useGlobalGuards(module.get(AuthGlobalGuard));
    app.useGlobalInterceptors(module.get(SchemaManagerInterceptor));
    await app.init();
    runs = module.get(GeneracionesService);
    repo = module.get(GeneracionesRepository);
    instancias = module.get(InstanciaService);
  });
  beforeEach(async () => {
    worker = (input, options) => Promise.resolve(generarAG(input, options));
    routing = { adminSchema: fixture.schema, userSchema: fixture.schema };
    await runs.procesarPendientes();
    // Solo el esquema aleatorio de la BD desechable: el borrado normal está
    // prohibido por los triggers de conservación del historial.
    await fixture.pg.query(
      `TRUNCATE TABLE "${fixture.schema}".class_session_records CASCADE`,
    );
    await db().schedule.deleteMany();
    await db().teacher.update({
      where: { id: teacherId },
      data: {
        scheduledHours: 0,
        maxHours: 2,
        puntajeEvaluacion: null,
        jobStatus: 'PartTime',
        isCoordinator: false,
      },
    });
    await db().teacherAvailability.deleteMany();
    await db().teacherAvailability.create({
      data: { teacherId, weekday: 'Lunes', startMinute: 480, endMinute: 565 },
    });
    await db().areaCourseHour.updateMany({
      where: { areaId: 1, courseId: 1 },
      data: { totalHours: 2 },
    });
    await db().schedule.createMany({
      data: [1, 2].map((hourSessionId) => ({
        classId: fixture.classId,
        courseId: 2,
        hourSessionId,
        weekday: 'Lunes' as const,
      })),
    });
  });
  afterAll(async () => {
    await app?.close();
    await fixture.close();
  });

  it('POST retorna ID y GET informa QUEUED/RUNNING/COMPLETED sin tocar schedules', async () => {
    const before = await snapshot(),
      job = await create();
    expect(job.estado).toBe('QUEUED');
    expect(await snapshot()).toEqual(before);
    const queued = body<{ estado: string; metricas: unknown }>(
      await api('get', '/' + job.id).expect(200),
    );
    expect(queued.estado).toBe('QUEUED');
    expect(queued.metricas).toBeNull();
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    worker = async (input, options) => {
      entered();
      await gate;
      return generarAG(input, options);
    };
    const processing = runs.procesarPendientes();
    await started;
    expect(
      body<{ estado: string }>(await api('get', '/' + job.id).expect(200))
        .estado,
    ).toBe('RUNNING');
    expect(await snapshot()).toEqual(before);
    release();
    await processing;
    const done = body<{
      estado: string;
      metricas: { sinDocente: number };
      propuesta: { factible: boolean };
    }>(await api('get', '/' + job.id).expect(200));
    expect(done.estado).toBe('COMPLETED');
    expect(done.metricas.sinDocente).toBe(0);
    expect(done.propuesta.factible).toBe(true);
    expect(done).not.toHaveProperty('source_snapshot');
    expect(await snapshot()).toEqual(before);
    expect(
      (await db().teacher.findUniqueOrThrow({ where: { id: teacherId } }))
        .scheduledHours,
    ).toBe(0);
  });

  it('solo aprobar aplica la propuesta, conserva IDs y recalcula cargas; repetir es idempotente', async () => {
    const before = await snapshot(),
      job = await completed();
    const approved = body<{ estado: string; horariosAplicados: number }>(
      await api('post', '/' + job.id + '/aprobar').expect(200),
    );
    expect(approved).toMatchObject({
      estado: 'APPROVED',
      horariosAplicados: 2,
    });
    const after = await snapshot();
    expect(after.map((item) => item.id)).toEqual(before.map((item) => item.id));
    expect(
      after.every(
        (item) => item.courseId === 1 && item.teacherId === teacherId,
      ),
    ).toBe(true);
    expect(
      (await db().teacher.findUniqueOrThrow({ where: { id: teacherId } }))
        .scheduledHours,
    ).toBe(2);
    await api('post', '/' + job.id + '/aprobar').expect(200);
    expect(await snapshot()).toEqual(after);
  });

  it('rechaza aprobar antes de terminar y propuestas incompletas', async () => {
    const before = await snapshot(),
      queued = await create();
    await api('post', '/' + queued.id + '/aprobar').expect(409);
    expect(await snapshot()).toEqual(before);
    await runs.procesarPendientes();
    await db().areaCourseHour.updateMany({ data: { totalHours: 4 } });
    const incomplete = await completed();
    const state = body<{ estado: string; propuesta: { factible: boolean } }>(
      await api('get', '/' + incomplete.id).expect(200),
    );
    expect(state.estado).toBe('COMPLETED');
    expect(state.propuesta.factible).toBe(false);
    await api('post', '/' + incomplete.id + '/aprobar').expect(409);
    expect(await snapshot()).toEqual(before);
  });

  it('un fallo del worker queda persistido y no crea propuestas ni modifica horarios', async () => {
    const before = await snapshot();
    worker = () => Promise.reject(new Error('Fallo controlado del AG'));
    const job = await completed();
    expect(
      body<{ estado: string; error: string; propuesta: unknown }>(
        await api('get', '/' + job.id).expect(200),
      ),
    ).toMatchObject({
      estado: 'FAILED',
      error: 'Fallo controlado del AG',
      propuesta: null,
    });
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    { maxHours: 1 },
    { puntajeEvaluacion: '17.1250' },
    { jobStatus: 'FullTime' as const },
    { isCoordinator: true },
  ])('rechaza datos base obsoletos antes de escribir: %j', async (change) => {
    const job = await completed(),
      before = await snapshot();
    await db().teacher.update({
      where: { id: teacherId },
      data: change,
    });
    const response = await api('post', '/' + job.id + '/aprobar').expect(409);
    expect(body<{ code: string }>(response).code).toBe(
      'GENERATION_SOURCE_CHANGED',
    );
    expect(await snapshot()).toEqual(before);
  });

  it('persiste puntaje decimal nullable y lo serializa con dedicación y coordinación', async () => {
    const before = await snapshot();
    const original = await db().teacher.findUniqueOrThrow({
      where: { id: teacherId },
    });
    expect(original.puntajeEvaluacion).toBeNull();
    await db().teacher.update({
      where: { id: teacherId },
      data: {
        puntajeEvaluacion: '17.1250',
        jobStatus: 'FullTime',
        isCoordinator: true,
      },
    });
    let observed = false;
    worker = (input, options) => {
      expect(input.docentes.find((t) => t.id === teacherId)).toMatchObject({
        puntaje_evaluacion: 17.125,
        jobStatus: 'FullTime',
        isCoordinator: true,
      });
      observed = true;
      return Promise.resolve(generarAG(input, options));
    };
    await completed();
    expect(observed).toBe(true);
    expect(await snapshot()).toEqual(before);
    for (const invalid of ['-1', 'NaN', 'Infinity'])
      await expect(
        fixture.pg.query(
          `UPDATE "${fixture.schema}".teachers SET puntaje_evaluacion=$1 WHERE id=$2`,
          [invalid, teacherId],
        ),
      ).rejects.toThrow();
  });

  it('impide roles no administradores aunque existan concesiones históricas', async () => {
    const job = await create();
    for (const role of ['monitor', 'teacher', 'supervisor', 'coordinator']) {
      await api('post', '', role).send(defaults).expect(401);
      await api('get', '/' + job.id, role).expect(401);
      await api('post', '/' + job.id + '/aprobar', role).expect(401);
    }
    await request(app.getHttpServer() as Server)
      .get('/generaciones/' + job.id)
      .expect(401);
  });

  it('no cruza procesos ni acepta seleccionar schema desde el cliente', async () => {
    const job = await create();
    routing = { adminSchema: fixture.otherSchema, userSchema: fixture.schema };
    await api('get', '/' + job.id).expect(404);
    await api('post', '/' + job.id + '/aprobar').expect(404);
    routing = { adminSchema: fixture.schema, userSchema: fixture.schema };
    await api('post')
      .set('X-Schema', fixture.otherSchema)
      .send(defaults)
      .expect(400);
    await api('post')
      .send({ ...defaults, schema: fixture.otherSchema })
      .expect(400);
  });

  it('valida parámetros, IDs y precondiciones de contexto', async () => {
    await api('post')
      .send({ ...defaults, poblacion: 1 })
      .expect(400);
    await api('post')
      .send({ ...defaults, pesos: { ajeno: 1 } })
      .expect(400);
    await api('get', '/no-uuid').expect(400);
    await api('get', '/' + randomUUID()).expect(404);
    await api('post')
      .set('X-Class-Session-Context', fixture.otherSchema)
      .send(defaults)
      .expect(409);
  });

  it('dos aprobaciones simultáneas aplican una sola vez', async () => {
    const job = await completed();
    const results = await Promise.all([
      api('post', '/' + job.id + '/aprobar'),
      api('post', '/' + job.id + '/aprobar'),
    ]);
    expect(results.some((item) => item.status === 200)).toBe(true);
    expect(results.every((item) => [200, 409].includes(item.status))).toBe(
      true,
    );
    expect(
      (await db().teacher.findUniqueOrThrow({ where: { id: teacherId } }))
        .scheduledHours,
    ).toBe(2);
    expect(
      (await snapshot()).every((item) => item.teacherId === teacherId),
    ).toBe(true);
  });

  it('una nueva instancia del consumidor recupera la cola persistida', async () => {
    const job = await create();
    const restarted = new GeneracionesService(repo, instancias, workerPort);
    try {
      await restarted.procesarPendientes();
      expect(
        body<{ estado: string }>(await api('get', '/' + job.id).expect(200))
          .estado,
      ).toBe('COMPLETED');
    } finally {
      await restarted.onModuleDestroy();
    }
  });

  it('dos consumidores no ejecutan el mismo trabajo dos veces', async () => {
    let executions = 0;
    worker = (input, options) => {
      executions++;
      return Promise.resolve(generarAG(input, options));
    };
    const job = await create();
    const other = new GeneracionesService(repo, instancias, workerPort);
    try {
      await Promise.all([
        runs.procesarPendientes(),
        other.procesarPendientes(),
      ]);
      expect(executions).toBe(1);
      expect(
        body<{ estado: string }>(await api('get', '/' + job.id).expect(200))
          .estado,
      ).toBe('COMPLETED');
    } finally {
      await other.onModuleDestroy();
    }
  });

  it('un RUNNING abandonado pasa a FAILED al expirar la lease', async () => {
    const job = await create();
    await repo.tx(
      fixture.schema,
      (tx) =>
        tx.$executeRaw`UPDATE generation_runs SET status='RUNNING',owner_token=${randomUUID()}::uuid,started_at=now(),lease_until=now()-interval '1 second' WHERE id=${job.id}::uuid`,
    );
    await runs.procesarPendientes();
    expect(
      body<{ estado: string }>(await api('get', '/' + job.id).expect(200))
        .estado,
    ).toBe('FAILED');
  });

  it('no confía en una bandera factible con restricciones manipuladas', async () => {
    worker = (input, options) => {
      const result = generarAG(input, options);
      result.horarios[0].teacherId = randomUUID();
      return Promise.resolve(result);
    };
    const before = await snapshot(),
      job = await completed();
    await api('post', '/' + job.id + '/aprobar').expect(409);
    expect(await snapshot()).toEqual(before);
  });

  it('las propuestas son inmutables en la BD', async () => {
    const job = await completed();
    await expect(
      repo.tx(
        fixture.schema,
        (tx) =>
          tx.$executeRaw`UPDATE proposals SET result='{}'::jsonb WHERE generation_run_id=${job.id}::uuid`,
      ),
    ).rejects.toThrow('GENERATION_PROPOSAL_IMMUTABLE');
  });

  it('preserva partes históricos cuando actualiza el mismo slot', async () => {
    const schedules = await snapshot(),
      record = await fixture.record();
    await db().classSessionRecord.update({
      where: { id: record.id },
      data: {
        scheduleId: schedules[0].id,
        courseId: 2,
        snapshot: { curso: 'Curso anterior' },
      },
    });
    const before = await db().classSessionRecord.findUniqueOrThrow({
        where: { id: record.id },
      }),
      job = await completed();
    await api('post', '/' + job.id + '/aprobar').expect(200);
    expect(
      await db().classSessionRecord.findUniqueOrThrow({
        where: { id: record.id },
      }),
    ).toEqual(before);
  });

  it('bloquea eliminar slots vinculados a partes', async () => {
    const schedules = await snapshot(),
      record = await fixture.record();
    await db().classSessionRecord.update({
      where: { id: record.id },
      data: { scheduleId: schedules[1].id },
    });
    await db().areaCourseHour.updateMany({ data: { totalHours: 1 } });
    const job = await completed();
    await api('post', '/' + job.id + '/aprobar').expect(409);
    expect(await snapshot()).toEqual(schedules);
  });

  it('revierte horarios, cargas y estado si falla una escritura al aprobar', async () => {
    const before = await snapshot(),
      job = await completed();
    await fixture.pg.query(
      `CREATE FUNCTION "${fixture.schema}".fail_generation_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST_APPROVAL_ROLLBACK'; END $$`,
    );
    await fixture.pg.query(
      `CREATE TRIGGER fail_generation_test BEFORE UPDATE ON "${fixture.schema}".teachers FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".fail_generation_test()`,
    );
    try {
      await api('post', '/' + job.id + '/aprobar').expect(500);
      expect(await snapshot()).toEqual(before);
      expect(
        body<{ estado: string }>(await api('get', '/' + job.id).expect(200))
          .estado,
      ).toBe('COMPLETED');
    } finally {
      await fixture.pg.query(
        `DROP TRIGGER fail_generation_test ON "${fixture.schema}".teachers`,
      );
      await fixture.pg.query(
        `DROP FUNCTION "${fixture.schema}".fail_generation_test()`,
      );
    }
  });
});
