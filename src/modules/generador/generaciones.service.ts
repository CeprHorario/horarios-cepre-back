import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  GeneracionesRepository,
  type GenerationRow,
  type ProposalRow,
} from './generaciones.repository';
import { InstanciaService } from './instancia.service';
import { parametrosAG } from './ag.params';
import { huella } from './generation-proposal';
import { exigirAdmin } from './generation-approval.service';
import type { CrearGeneracionDto } from './generaciones.dto';
import type { SessionPrincipal } from '../class-session-records/session.types';
import type { ejecutarAGEnWorker } from './ag.runner';

export const GENERATION_WORKER = Symbol('GENERATION_WORKER');

@Injectable()
export class GeneracionesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GeneracionesService.name);
  private timer?: NodeJS.Timeout;
  private draining?: Promise<void>;
  private controller?: AbortController;
  private closing = false;
  constructor(
    private readonly repo: GeneracionesRepository,
    private readonly instancias: InstanciaService,
    @Inject(GENERATION_WORKER)
    private readonly worker: typeof ejecutarAGEnWorker,
  ) {}
  private enabled() {
    return (
      process.env.GENERATION_TASK_ENABLED === 'true' ||
      (process.env.NODE_ENV !== 'test' &&
        process.env.GENERATION_TASK_ENABLED !== 'false')
    );
  }
  onModuleInit() {
    if (this.enabled()) {
      this.timer = setInterval(() => this.kick(), 10000);
      this.timer.unref();
      this.kick();
    }
  }
  async onModuleDestroy() {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    this.controller?.abort();
    await this.draining?.catch(() => undefined);
  }
  private kick() {
    if (this.enabled())
      void this.procesarPendientes().catch((error) =>
        this.logger.error(
          error instanceof Error
            ? error.message
            : 'No se pudo procesar la cola de generaciones',
        ),
      );
  }

  async crear(principal: SessionPrincipal, body: CrearGeneracionDto) {
    exigirAdmin(principal);
    const schema = this.repo.schema();
    const { timeoutMs = 60000, ...options } = body;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000)
      throw new BadRequestException('timeoutMs inválido');
    let parameters;
    try {
      parameters = parametrosAG(options);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Parámetros inválidos',
      );
    }
    if (!(await this.repo.preparado(schema)))
      throw new ServiceUnavailableException(
        'Falta aplicar la migración de generaciones',
      );
    const instancia = await this.instancias.cargar();
    const id = randomUUID(),
      sourceHash = huella(instancia);
    await this.repo.tx(schema, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${schema + ':generation-queue'}))`;
      const [pending] = await tx.$queryRaw<
        { total: number }[]
      >`SELECT count(*)::int AS total FROM generation_runs WHERE status IN ('QUEUED','RUNNING')`;
      if (pending.total >= 20)
        throw new HttpException(
          'Ya hay 20 generaciones pendientes en este proceso',
          429,
        );
      await tx.$executeRaw`INSERT INTO generation_runs(id,requested_by,parameters,source_snapshot,source_sha256,timeout_ms) VALUES(${id}::uuid,${principal.userId}::uuid,${JSON.stringify(parameters)}::jsonb,${JSON.stringify(instancia)}::jsonb,${sourceHash},${timeoutMs})`;
    });
    this.kick();
    return { id, estado: 'QUEUED' as const };
  }
  async consultar(principal: SessionPrincipal, id: string) {
    exigirAdmin(principal);
    const schema = this.repo.schema();
    return this.repo.tx(schema, async (tx) => {
      const [run] = await tx.$queryRaw<
        GenerationRow[]
      >`SELECT * FROM generation_runs WHERE id=${id}::uuid`;
      if (!run)
        throw new NotFoundException('Generación no encontrada en este proceso');
      const [proposal] = await tx.$queryRaw<
        ProposalRow[]
      >`SELECT * FROM proposals WHERE generation_run_id=${id}::uuid`;
      return {
        id: run.id,
        estado: run.status,
        parametros: run.parameters,
        error: run.error,
        creadoEn: run.created_at,
        iniciadoEn: run.started_at,
        finalizadoEn: run.finished_at,
        aprobadoEn: run.approved_at,
        aprobadoPor: run.approved_by,
        metricas: proposal?.result.metricas ?? null,
        propuestaId: proposal?.id ?? null,
        propuesta: proposal?.result ?? null,
      };
    });
  }

  /** Consumidor único por backend. La cola y las leases están persistidas en PG. */
  procesarPendientes(): Promise<void> {
    if (this.draining) return this.draining;
    if (this.closing) return Promise.resolve();
    this.draining = this.drain().finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }
  private async drain() {
    while (!this.closing) {
      const candidates: { schema: string; id: string; created_at: Date }[] = [];
      for (const schema of await this.repo.esquemas())
        await this.repo.tx(schema, async (tx) => {
          await tx.$executeRaw`UPDATE generation_runs SET status='FAILED',error='La ejecución se interrumpió y perdió su lease. Inicia una nueva generación',finished_at=now(),lease_until=NULL WHERE status='RUNNING' AND lease_until<now()`;
          const [job] = await tx.$queryRaw<
            { id: string; created_at: Date }[]
          >`SELECT id,created_at FROM generation_runs WHERE status='QUEUED' ORDER BY created_at,id LIMIT 1`;
          if (job) candidates.push({ ...job, schema });
        });
      candidates.sort(
        (a, b) =>
          a.created_at.getTime() - b.created_at.getTime() ||
          a.id.localeCompare(b.id),
      );
      if (!candidates.length) return;
      const selected = candidates[0],
        token = randomUUID();
      const [job] = await this.repo.tx(
        selected.schema,
        (tx) =>
          tx.$queryRaw<
            GenerationRow[]
          >`UPDATE generation_runs SET status='RUNNING',owner_token=${token}::uuid,started_at=now(),lease_until=now()+interval '30 seconds' WHERE id=${selected.id}::uuid AND status='QUEUED' RETURNING *`,
      );
      if (job) await this.ejecutar(selected.schema, job, token);
    }
  }
  private async ejecutar(schema: string, job: GenerationRow, token: string) {
    const controller = new AbortController();
    this.controller = controller;
    if (this.closing) controller.abort();
    const heartbeat = setInterval(() => {
      void this.repo
        .tx(
          schema,
          (tx) =>
            tx.$executeRaw`UPDATE generation_runs SET lease_until=now()+interval '30 seconds' WHERE id=${job.id}::uuid AND owner_token=${token}::uuid AND status='RUNNING'`,
        )
        .then((changed) => {
          if (changed !== 1) controller.abort();
        })
        .catch(() => controller.abort());
    }, 5000);
    heartbeat.unref();
    try {
      if (huella(job.source_snapshot) !== job.source_sha256)
        throw new Error('El snapshot no supera la verificación de integridad');
      const result = await this.worker(job.source_snapshot, job.parameters, {
        signal: controller.signal,
        timeoutMs: job.timeout_ms,
      });
      await this.repo.tx(schema, async (tx) => {
        const rows = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM generation_runs WHERE id=${job.id}::uuid AND owner_token=${token}::uuid AND status='RUNNING' FOR UPDATE`;
        if (!rows.length) return;
        await tx.$executeRaw`INSERT INTO proposals(generation_run_id,result,metrics,feasible,cost,result_sha256) VALUES(${job.id}::uuid,${JSON.stringify(result)}::jsonb,${JSON.stringify(result.metricas)}::jsonb,${result.factible},${result.costo},${huella(result)})`;
        await tx.$executeRaw`UPDATE generation_runs SET status='COMPLETED',finished_at=now(),lease_until=NULL WHERE id=${job.id}::uuid AND owner_token=${token}::uuid AND status='RUNNING'`;
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message.slice(0, 500)
          : 'No se pudo completar la generación';
      await this.repo
        .tx(
          schema,
          (tx) =>
            tx.$executeRaw`UPDATE generation_runs SET status='FAILED',error=${message},finished_at=now(),lease_until=NULL WHERE id=${job.id}::uuid AND owner_token=${token}::uuid AND status='RUNNING'`,
        )
        .catch(() =>
          this.logger.error(
            'No se pudo finalizar una generación; se recuperará al expirar su lease',
          ),
        );
    } finally {
      clearInterval(heartbeat);
      this.controller = undefined;
    }
  }
}
