import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '@database/prisma/prisma.service';
import { assertSchemaName } from '@database/schema-manager/schema-name';
import type { Prisma } from '../../generated/prisma/client';
import type { Instancia } from './instancia';
import type { ParametrosAG, ResultadoAG } from './ag.types';

export type EstadoGeneracion =
  'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'APPROVED';
export interface GenerationRow {
  id: string;
  status: EstadoGeneracion;
  requested_by: string;
  parameters: ParametrosAG;
  source_snapshot: Instancia;
  source_sha256: string;
  timeout_ms: number;
  owner_token: string | null;
  lease_until: Date | null;
  error: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  approved_at: Date | null;
  approved_by: string | null;
  applied_count: number | null;
}
export interface ProposalRow {
  id: string;
  generation_run_id: string;
  result: ResultadoAG;
  result_sha256: string;
}

@Injectable()
export class GeneracionesRepository {
  constructor(private readonly prisma: PrismaService) {}
  schema(): string {
    const schema = this.prisma.getSchemaName();
    if (schema === 'core_schema')
      throw new BadRequestException('Selecciona un proceso de admisión');
    return schema;
  }
  tx<T>(
    schema: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    isolationLevel: Prisma.TransactionIsolationLevel = 'ReadCommitted',
  ): Promise<T> {
    assertSchemaName(schema);
    return this.prisma.getClientForSchema(schema).$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('search_path',${schema},true)`;
        return work(tx);
      },
      { isolationLevel, maxWait: 5000, timeout: 30000 },
    );
  }
  async esquemas(): Promise<string[]> {
    const rows = await this.prisma.getClientForSchema('core_schema').$queryRaw<
      { name: string }[]
    >`SELECT p.name FROM public.admission_processes p JOIN pg_namespace n ON n.nspname=p.name JOIN pg_class c ON c.relnamespace=n.oid AND c.relname='generation_runs' ORDER BY p.id`;
    return rows.map((row) => row.name);
  }
  async preparado(schema: string): Promise<boolean> {
    assertSchemaName(schema);
    const [row] = await this.prisma.getClientForSchema(schema).$queryRaw<
      { ready: boolean }[]
    >`SELECT to_regclass(${schema + '.generation_runs'}) IS NOT NULL AS ready`;
    return row.ready;
  }
}
