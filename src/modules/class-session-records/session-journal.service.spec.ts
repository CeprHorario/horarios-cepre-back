import { jest } from '@jest/globals';
import type { PrismaClient } from '../../generated/prisma/client';
import type { ClassSessionRecordsService } from './class-session-records.service';
import { SessionJournalService } from './session-journal.service';

describe('SessionJournalService materialize', () => {
  it('con la jornada completa no reconstruye horarios y aplica los reemplazos aprobados', async () => {
    const now = new Date('2026-12-21T15:00:00Z');
    const rows = (sql: string): unknown[] => {
      if (sql.includes('break_minutes')) return [{ breakMinutes: 5 }];
      if (sql.includes('current_setting')) return [{ value: null }];
      return [];
    };
    const findMany = jest.fn();
    const executed: string[] = [];
    const tx = {
      $queryRaw: (sql: TemplateStringsArray) =>
        Promise.resolve(rows(sql.join('?'))),
      $executeRaw: (sql: TemplateStringsArray) => {
        executed.push(sql.join('?'));
        return Promise.resolve(0);
      },
      sessionOperationalConfig: {
        findUniqueOrThrow: () =>
          Promise.resolve({
            enabled: true,
            startsOn: new Date('2026-01-01'),
            endsOn: new Date('2026-12-31'),
          }),
      },
      schedule: { findMany },
    };
    const records = {
      clock: () => Promise.resolve(now),
      now: () => Promise.resolve(now),
      transaction: (
        _client: unknown,
        _schema: string,
        work: (value: typeof tx) => Promise<unknown>,
      ) => work(tx),
    };
    const journal = new SessionJournalService(
      records as unknown as ClassSessionRecordsService,
    );

    await expect(
      journal.materialize({} as PrismaClient, 'proceso', '2026-12-21'),
    ).resolves.toEqual({ created: 0 });
    expect(findMany).not.toHaveBeenCalled();
    expect(executed.some((sql) => sql.includes('REPLACEMENT_APPLIED'))).toBe(
      true,
    );
  });
});
