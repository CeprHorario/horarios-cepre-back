import { SessionFilesFixture } from './helpers/session-files-fixtures';
import { ClassSessionRecordsService } from '../src/modules/class-session-records/class-session-records.service';
import { SessionJournalService } from '../src/modules/class-session-records/session-journal.service';
import type { SessionPrincipal } from '../src/modules/class-session-records/session.types';
import { PrismaService } from '../src/database/prisma/prisma.service';
import { SchemaManagerService } from '../src/database/schema-manager/schema-manger.service';

const COMMENT = 'Falta la captura final del bloque';
const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
suite('Revisión de supervisión y habilitación temporal', () => {
  const f = new SessionFilesFixture();
  const schemas = {
    assertAvailable: () => Promise.resolve(),
  } as unknown as SchemaManagerService;
  let records: ClassSessionRecordsService, journal: SessionJournalService;
  const as = <T>(name: string, work: (p: SessionPrincipal) => Promise<T>) =>
    f.context.run(
      {
        schema: f.schema,
        routing: { adminSchema: f.schema, userSchema: f.schema },
      },
      () => work(f.principals[name]),
    );
  const notices = async (kind?: string) =>
    (
      await f.pg.query<{
        recipient_id: string;
        kind: string;
        title: string;
        message: string;
        dedupe_key: string;
      }>(
        'SELECT recipient_id,kind,title,message,dedupe_key FROM public.operation_notifications WHERE process_schema=$1 AND ($2::text IS NULL OR kind=$2) ORDER BY id',
        [f.schema, kind ?? null],
      )
    ).rows;
  const review = (
    r: { id: number; version: number },
    result: string,
    comments?: string,
  ) =>
    as('supervisor', (p) =>
      journal.review(p, r.id, {
        expectedVersion: r.version,
        result,
        comments,
        confirmed: true,
      }),
    );

  beforeAll(async () => {
    await f.initialize();
    records = new ClassSessionRecordsService(
      f.apiPrisma as unknown as PrismaService,
      f.context,
      schemas,
    );
    journal = new SessionJournalService(records);
  }, 60000);
  afterAll(async () => {
    await f.pg.query(
      'DELETE FROM public.operation_notifications WHERE process_schema=$1',
      [f.schema],
    );
    await f.close();
  });

  it('«Observado» exige un comentario de al menos 10 caracteres', async () => {
    const record = await f.record();
    const message =
      'Escribe un comentario de al menos 10 caracteres para marcar el parte como observado';
    await expect(review(record, 'OBSERVED')).rejects.toMatchObject({
      status: 400,
      message,
    });
    await expect(
      review(record, 'OBSERVED', '   corto    '),
    ).rejects.toMatchObject({ status: 400, message });
    expect(
      await f.client().sessionReview.count({ where: { recordId: record.id } }),
    ).toBe(0);
  });

  it('con comentario válido avisa solo al monitor, una vez y sin el comentario', async () => {
    const record = await f.record();
    const saved = await review(record, 'OBSERVED', COMMENT);
    const rows = await notices('part.review.observed');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recipient_id: f.principals.monitor.userId,
      title: 'Supervisión observó el parte',
      dedupe_key: `${f.schema}:review:${saved.id}`,
    });
    expect(rows[0].message).toContain('Revisiones por versión');
    expect(rows[0].message).not.toContain(COMMENT);
    expect(rows[0].message).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    // Administración, supervisión y otros no reciben este aviso.
    expect(
      (await notices()).filter(
        (n) => n.recipient_id !== f.principals.monitor.userId,
      ),
    ).toHaveLength(0);
  });

  it('«Conforme» no exige comentario ni genera aviso', async () => {
    const before = (await notices()).length;
    const record = await f.record();
    await review(record, 'CONFORMING');
    expect(await notices()).toHaveLength(before);
  });

  it('un monitor inactivo no recibe el aviso de observación', async () => {
    const record = await f.record();
    await f.client().user.update({
      where: { id: f.principals.monitor.userId },
      data: { isActive: false },
    });
    try {
      const before = (await notices('part.review.observed')).length;
      await review(record, 'OBSERVED', COMMENT);
      expect(await notices('part.review.observed')).toHaveLength(before);
    } finally {
      await f.client().user.update({
        where: { id: f.principals.monitor.userId },
        data: { isActive: true },
      });
    }
  });

  it('pide la confirmación explícita en tuteo', async () => {
    const record = await f.record();
    await expect(
      as('supervisor', (p) =>
        journal.review(p, record.id, {
          expectedVersion: record.version,
          result: 'CONFORMING',
          confirmed: false,
        }),
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Confirma explícitamente la revisión',
    });
  });

  it('la habilitación temporal con vencimiento pasado explica la regla', async () => {
    const record = await f.record();
    await expect(
      as('admin', (p) =>
        journal.grant(p, record.id, {
          expectedVersion: record.version,
          accountId: f.principals.monitor.userId,
          expiresAt: new Date(Date.now() - 60000).toISOString(),
          reason: 'Habilitación de prueba explícita',
        }),
      ),
    ).rejects.toMatchObject({
      status: 400,
      message:
        'El vencimiento debe ser posterior a la hora actual (hora de Lima)',
    });
  });
});
